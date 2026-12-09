//! Opt-in wall-clock budgets for tests.
//!
//! Wall-clock bounds fail on shared or loaded machines (a 2 s bound took 3.37 s on a busy runner), so
//! tests enforce them only when `CGS_PERF_ASSERTS=1`. The rest of each test always runs. Run them on a quiet
//! machine with:
//!
//! ```text
//! CGS_PERF_ASSERTS=1 cargo test --release --workspace
//! ```

/// True when `CGS_PERF_ASSERTS=1`.
pub fn enabled() -> bool {
    std::env::var("CGS_PERF_ASSERTS").is_ok_and(|v| v == "1")
}

/// Fail when `elapsed_ms >= budget_ms` and perf asserts are on; otherwise only report the timing.
#[track_caller]
pub fn check_ms(what: &str, elapsed_ms: f64, budget_ms: f64) {
    if enabled() {
        assert!(
            elapsed_ms < budget_ms,
            "{what} took {elapsed_ms:.2} ms (budget < {budget_ms:.0} ms)"
        );
    } else if elapsed_ms >= budget_ms {
        eprintln!("[perf] {what} took {elapsed_ms:.2} ms (budget < {budget_ms:.0} ms, not enforced; set CGS_PERF_ASSERTS=1)");
    }
}

/// [`check_ms`] for a [`std::time::Duration`].
#[track_caller]
pub fn check(what: &str, elapsed: std::time::Duration, budget: std::time::Duration) {
    check_ms(what, elapsed.as_secs_f64() * 1e3, budget.as_secs_f64() * 1e3);
}
