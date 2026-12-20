# App-managed toolkit environments

Each directory is one environment group that HaloSight installs with one button
(Settings, Scientific Backends, Environments) into its own data directory:

| Group | Contents |
|---|---|
| `cgm` | CGM absorption-line analysis and simulation readers |
| `sed` | Stellar population synthesis, SED fitting and photometry |
| `dyn` | Galactic dynamics, cosmology and halo models |
| `jax` | JAX-based galaxy and halo modelling |
| `ppxf` | pPXF full-spectrum stellar kinematics and gas fitting (isolated, opt-in non-commercial licence) |
| `radex` | RADEX non-LTE molecular line radiative transfer (`pythonradex` + Astropy/SciPy) |
| `cigale` | CIGALE UV-to-Radio energy-balance SED fitting (`pcigale`, CeCILL-2.0, builds template DB) |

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
  On Unix, the root defaults to private `0700` (existing broader permissions are warned about
  and tightened to `0700`; world-writable roots are refused). For shared cluster installations
  built by an admin and read by a group, set `CGS_ENVS_SHARED=1`: the root uses `0750`
  (preserving `2750` setgid if already set) so group members have read/execute access without
  write access, and group-writable (`g+w`) or world-writable (`o+w`) roots are refused.
  Installs use `uv` from `CGS_UV`, `<root>/tools/uv/<version>/`, `<root>/tools/uv/uv` or `PATH`; `uv`
  downloads and manages CPython per group (default `3.12`, configurable via
  `requires-python` or `[tool.halosight].python-version`), independent of host Python
  (host fallbacks below Python `3.10` such as legacy `3.9.6` are refused with a diagnostic).
  Before `uv sync`, preflight checks verify `uv` availability/auto-bootstrap, `git`/`git-lfs`
  when the group has git dependencies, and available disk space on the environments root,
  exposing OS-specific macOS/Linux/Windows install hints via `GET /api/envs`.
  With none of these, the first install fetches the uv pinned in `uv-pins.txt` (version plus a sha256 per
  platform) into `<root>/tools/uv/<version>/`: from the archive the desktop app ships in this folder, else
  from the uv GitHub release. The sha256 is checked before anything is unpacked. Docker and Apptainer
  images put the same pinned uv on `PATH` (`scripts/fetch_uv.sh`).
