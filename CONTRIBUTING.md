# Contributing to HaloSight

Thank you for contributing to **HaloSight**. We welcome bug reports, astrophysics engine improvements, new simulation format adapters, UI accessibility refinements, and documentation fixes.

**AI-Assisted Contributions Welcome:** Pull requests crafted with AI coding assistants (Claude, Antigravity, Codex, or any other tool) are warmly welcome alongside hand-written contributions. Our primary requirement is **scientific accuracy and reproducible verification** — physically sound calculations, honest provenance, and passing local checks (`make check`, unit tests, and visual QA where applicable).

---

## 1. Local Development Workflow

```bash
# Install frontend dependencies and verify toolchain
make setup

# Run the full workstation locally (http://127.0.0.1:8790)
make dev

# Run the core local CI checks before pushing (workspace + src-tauri clippy/test, tsc + vite build + UI tests,
# UI invariant audit, pytest, release readiness, Astro-3DGS gate; src-tauri needs Linux WebKitGTK dev packages)
make check
```

For iterative frontend work with hot module reload:
```bash
# Terminal 1: Rust backend on :8790 (reads CGS_BIND, or use: cargo run --bin cgs -- serve --port 8790)
CGS_BIND=127.0.0.1:8790 cargo run --bin cgs-server

# Terminal 2: Vite dev server on :5173
cd ui && npm run dev
```

---

## 2. Non-Negotiable Engineering & Design Invariants

Every pull request must preserve these six repository invariants:

1. **Pure-Rust `cgs-core` (Zero `libhdf5-dev` Compile Dependency):** Never add `hdf5-sys` or system C library build dependencies to `crates/cgs-core`. Keep native FITS/NPZ/CGS1/`.cgs-idx` loaders in pure Rust and route HDF5 through `scripts/hdf5_mmap_bridge.py`.
2. **`portals/` Sync Discipline:** Files under `portals/{cgm,icm,igm,ism,shared}/` are synced from upstream portals via `scripts/sync_portals.sh` (all files under `portals/**`, including `unified3d/`, `local3d/`, and `learn/`, are marked `linguist-vendored` in `.gitattributes`). Avoid editing synced portal copies by hand unless updating `portals/unified3d/` directly or running `scripts/sync_portals.sh --dedup-only`. A full sync generates `portals/SYNC_MANIFEST.json` locally (not committed in the repository) and refuses to run while any synced file differs from what it would produce and from `portals/SYNC_MANIFEST.json` (it lists them and leaves `portals/` untouched): upstream such edits to the sister repos, add HaloSight-owned files to `HALOSIGHT_KEEP`, or pass `--force` to discard them. The HaloSight `<head>` block for the portal `index.html` files lives in `scripts/portal_assets/head_snippet.html`.
3. **Zero Middle Dots (`·` / `•`):** Both UI chrome (`ui/`, `portals/unified3d/`) and documentation (`README.md`, `assets/`) enforce **0 middle dots**. Use 1 px hairline `.v-sep` / `.sb-sep` dividers in UI and `|` separators in text.
4. **Native OS Typography & Apple HIG Restraint:** Never import external web fonts (`Inter`, `JetBrains Mono`, Google Fonts). Use `-apple-system / SF Pro Text / system-ui` and `ui-monospace` with tabular numerals at `>= 13px` readable scale. Keep Calm Graphite dark and Warm-Neutral light contrast `>= 4.5:1` (WCAG AA).
5. **Scientific Honesty & Reproducibility:** Never fabricate physical detections, never silently swallow numerical errors, and keep all synthetic presets explicitly tagged as `demo-*`. Update `USEOFDATA.md` whenever introducing a new simulation schema, CLOUDY table, or physical approximation.
6. **Clean Git Hygiene:** Never commit `ui/node_modules/`, `target/`, `.cgs-cache/`, or raw `.hdf5`/`.fits` datasets.

---

## 3. Running Verification & Visual QA

| Check | Command | What It Verifies |
| :--- | :--- | :--- |
| Rust lint & unit tests | `make test` | `cargo clippy --workspace --all-targets -- -D warnings` and `cargo test --workspace` |
| Core local checks | `make check` | Workspace and `src-tauri` clippy + tests, `tsc --noEmit` + `vite build` + UI unit tests, UI/README invariant audit, pytest, `verify_release_readiness.py`, Astro-3DGS gate. Not included (run in `.github/workflows/ci.yml`): `CGS_REQUIRE_H5=1` on `cargo test`, `build-flag-parity`, `python-sdk` (`mypy --strict` + wheel smoke tests across Python 3.10/3.12/3.13), `grizli-signatures`, the inline `docs-site` zero-CDN check, and `ui-e2e` headless Playwright checks |
| 69-step Playwright QA | `make qa` | All 4 scales, Dark/Light contrast, `0` middle dots, `0` overlaps down to `1024 × 700`, `< 10 ms` SSD cache, `/ws/live`, Native Voronoi Super-Res, Ask Chat & 5-Case Explainer |
| Core engine benchmark | `make bench` | Release-mode KD-tree, SALSA raycast, 16-ion Voigt, and $N^3$ voxelization throughput |
| Wall-clock test budgets | `CGS_PERF_ASSERTS=1 cargo test --release --workspace` | Route latency ceilings, cache-hit medians and throughput budgets in the Rust tests. These are off by default because they fail on loaded machines; run them on a quiet machine. Without the variable, an exceeded budget is only printed |

Timeout tests do not time the host. They let a child process hang for 60 s and check the call returns in well under that, or they check the returned status. A wall-clock bound only goes through `cgs_core::perf_accel::budget`.

---

## 4. Pull Request Checklist

- [ ] `make check` passes locally with zero warnings and zero TypeScript errors.
- [ ] UI or rendering changes pass `make qa` (or targeted Playwright steps) in both Calm Graphite dark and Warm-Neutral light themes with `0` console errors and `0` overlaps.
- [ ] New REST/WS endpoints are documented in [`docs/API.md`](docs/API.md).
- [ ] New SVG assets parse cleanly with XML validation and respect `prefers-reduced-motion`.
- [ ] Commit messages follow Conventional Commits (`feat(...)`, `fix(...)`, `docs(...)`, `perf(...)`, `test(...)`).

---

## 5. Changelog and Release Notes

`scripts/release_notes.py` builds the GitHub release text and the in-app update notes from
`CHANGELOG.md`. A release stops before building if its section breaks the rules for highlights.

- **Highlights:** each version starts with a hand-written `### Highlights` block of at most 6
  bullets. Each is one plain sentence of at most 140 characters about what a user can now do. No PR
  numbers, file names, function names, code or nested bullets. Only list what is merged.
- **Changes:** one bullet per change under `### Added`, `### Changed` or `### Fixed`, ending with
  the PR number. Put the result in the first sentence, in at most 160 characters: the release page
  shows only that. Detail belongs in the pull request.
- **Bold** is only for a feature name at the start of a bullet.

Check the block at any time with `python3 scripts/release_notes.py --version Unreleased --short`.
