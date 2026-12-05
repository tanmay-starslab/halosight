//! Data-root rule shared by the `#[ignore]`d real-data suites (`sol_real_datasets`,
//! `sol_cohesion_audit`). One rule for both files:
//!
//! - `CGS_SOL_DATA_DIR` unset and no per-dataset variable: the test prints `SKIP` and returns.
//! - `CGS_SOL_DATA_DIR` set: every dataset the test references is required, and a missing file
//!   fails the test (so a half-mounted data root cannot pass by running fewer checks).
//! - A per-dataset variable (`HALOSIGHT_TEST_*`) points at that one dataset and must exist.
//!
//! On ASU Sol the root is `/scratch/tsingh65`; `scripts/run_sol_real_data.sh` sets it and logs
//! each run in `docs/VALIDATION_SOL_REAL_DATA.md`, which lists every dataset and variable.

use std::path::PathBuf;

/// Pure resolver behind [`sol_data_path`], kept free of process env so it can be unit-tested.
/// `None` means skip; `Some` is always an existing path.
pub fn resolve_sol_path(root: Option<&str>, explicit: Option<&str>, rel: &str) -> Option<PathBuf> {
    let path = match (non_empty(explicit), non_empty(root)) {
        (Some(p), _) => PathBuf::from(p),
        (None, Some(r)) => PathBuf::from(r).join(rel),
        (None, None) => return None,
    };
    assert!(
        path.exists(),
        "real-data dataset missing: {} (CGS_SOL_DATA_DIR or the per-dataset variable is set, \
         so every referenced dataset is required)",
        path.display()
    );
    Some(path)
}

fn non_empty(v: Option<&str>) -> Option<&str> {
    v.map(str::trim).filter(|s| !s.is_empty())
}

/// Path of one real dataset under the rule above (`env_key` is its per-dataset override).
pub fn sol_data_path(env_key: &str, rel: &str) -> Option<PathBuf> {
    let root = std::env::var("CGS_SOL_DATA_DIR").ok();
    let explicit = std::env::var(env_key).ok();
    let path = resolve_sol_path(root.as_deref(), explicit.as_deref(), rel);
    if path.is_none() {
        eprintln!("SKIP: CGS_SOL_DATA_DIR and {env_key} unset, {rel} not checked");
    }
    path
}
