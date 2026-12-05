# App-managed toolkit environments

Each directory is one environment group that HaloSight installs with one button
(Settings, Scientific Backends, Environments) into its own data directory:

| Group | Contents |
|---|---|
| `cgm` | CGM absorption-line analysis and simulation readers |
| `sed` | Stellar population synthesis, SED fitting and photometry |
| `dyn` | Galactic dynamics, cosmology and halo models |
| `jax` | JAX-based galaxy and halo modelling |

- `pyproject.toml` lists the members; `[tool.halosight] selftest-imports` is what the
  self-test imports after an install. `uv.lock` pins every package with sha256 hashes
  (git sources are pinned to a commit SHA, which cannot be hashed).
- The server bundles these files at build time (`crates/cgs-server/src/envs.rs`). When the
  bundled lock differs from the installed one the app shows "Update available"; nothing
  updates on its own.
- Once a group is installed, its toolkits run in it: labs (manifest `env`), the upstream
  runner, the spectroscopy, SED, dynamics and RT workbench runs, and the Backends probe. Each
  result carries `env_group` (null when the server's own interpreter ran it). Without the env
  they run in the server's interpreter as before; `CGS_PYTHON` overrides every group.
- Regenerate locks with `scripts/lock_envs.sh [--upgrade] [group]`. Never edit a lock by hand.
- Where envs go: `CGS_ENVS_DIR`, else `$XDG_DATA_HOME/halosight` (Linux),
  `~/Library/Application Support/HaloSight` (macOS) or `%LOCALAPPDATA%\HaloSight` (Windows).
  Installs need `uv` (`CGS_UV`, `<root>/tools/uv/uv`, or `PATH`); uv provides CPython 3.12.
