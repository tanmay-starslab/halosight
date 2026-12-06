# Security Policy

## Supported Versions

Security fixes are applied to the latest `main` branch and the current minor release line (`0.8.x`).

| Version | Supported |
| :--- | :--- |
| `0.8.x` / `main` | Yes |
| `< 0.8.0` | No |

## Reporting a Vulnerability

Please **do not** open a public GitHub issue for suspected security vulnerabilities.

1. Use [GitHub Security Advisories](https://github.com/tanmay-starslab/halosight/security/advisories/new) (`Security -> Advisories -> Report a vulnerability`) to submit a private report with:
   - Affected component (`cgs-server`, `cgs-core`, `cgs-cli`, `src-tauri`, `ui/`, or Python SDK/MCP)
   - Reproduction steps or proof-of-concept request/payload
   - Impact assessment and any suggested mitigation
2. If you cannot use GitHub Security Advisories, contact the repository maintainer (`tanmay-starslab`) privately via GitHub before public disclosure.
3. We aim to acknowledge reports within 72 hours and coordinate a fix and release timeline with the reporter before public disclosure.

## Security Model & Trust Boundaries

HaloSight is designed as a local scientific workstation that can also be deployed on trusted HPC/remote hosts behind explicit authentication and proxy configuration:

- **Loopback by default & fail-closed remote binds:** `cgs-server` binds to `127.0.0.1:8790` by default. Non-loopback binds fail closed unless `CGS_AUTH_TOKEN` is configured (or `CGS_ALLOW_UNAUTHENTICATED_REMOTE=1` is explicitly set).
- **Privileged host execution routes:** Local terminal/PTY (`crates/cgs-server/src/terminal_api.rs`), SSH/Slurm cluster execution (`remote_ssh.rs`, `slurm_cluster.rs`), Jupyter/Python execution (`jupyter_bridge.rs`), managed environment installation (`envs.rs`, `backends_install.rs`), and AI tool execution (`ai_workspace.rs`) are gated behind opt-in flags, loopback/origin checks, and root `CGS_AUTH_TOKEN` authentication. Scoped embed session cookies (`/auth/embed`) are explicitly blocked from privileged host/filesystem/cluster routes.
- **WebSocket `/ws/live` auth:** `/ws/live` enforces `CGS_LIVE_TOKEN` when set, and falls back to `CGS_AUTH_TOKEN` whenever `CGS_LIVE_TOKEN` is unset.
- **Reverse-proxy headers:** `X-Forwarded-Proto` and `Forwarded` headers are ignored unless the peer IP matches `CGS_TRUSTED_PROXIES`.
- **Path confinement & pure-Rust data loaders:** Local dataset inspection/opening, `CGSPACK1` packfiles, and Hugging Face cache proxies enforce canonical path confinement, reject symlinks and `..` traversal, and avoid compile-time C `libhdf5-dev` linking in `cgs-core`.

See [ARCHITECTURE.md](ARCHITECTURE.md) and [CONTRIBUTING.md](CONTRIBUTING.md) for architectural invariants and verification commands.
