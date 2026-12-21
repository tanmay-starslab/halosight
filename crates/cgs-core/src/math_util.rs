//! Shared pure-Rust numerical, linear algebra, vector, and deterministic PRNG utilities
//! consolidated across `cgs-core`.

/// Deterministic fast SplitMix64 PRNG.
#[derive(Debug, Clone, Copy)]
pub struct SplitMix64 {
    state: u64,
}

impl SplitMix64 {
    /// Construct a new SplitMix64 generator from a 64-bit seed.
    #[inline]
    pub fn new(seed: u64) -> Self {
        Self { state: seed }
    }

    /// Advance the state and return the next uniformly distributed 64-bit integer.
    #[inline]
    pub fn next_u64(&mut self) -> u64 {
        self.state = self.state.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.state;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }

    /// Return a uniform `f64` in `[0, 1)`.
    #[inline]
    pub fn next_f64(&mut self) -> f64 {
        ((self.next_u64() >> 11) as f64) * (1.0 / ((1u64 << 53) as f64))
    }

    /// Return a standard normal variate `N(0, 1)` via Box–Muller transform.
    #[inline]
    pub fn next_normal(&mut self) -> f64 {
        let u1 = self.next_f64().max(1e-12);
        let u2 = self.next_f64();
        (-2.0 * u1.ln()).sqrt() * (std::f64::consts::TAU * u2).cos()
    }

    /// Alias for [`Self::next_normal`] retained for existing callers.
    #[inline]
    pub fn next_gaussian(&mut self) -> f64 {
        self.next_normal()
    }
}

/// Clamp `val` to `[min, max]`, substituting `fallback.clamp(min, max)` if `val` is non-finite.
#[inline]
pub fn finite_clamp(val: f64, min: f64, max: f64, fallback: f64) -> f64 {
    if val.is_finite() {
        val.clamp(min, max)
    } else {
        fallback.clamp(min, max)
    }
}

/// 3D Euclidean dot product.
#[inline]
pub fn dot3(a: [f64; 3], b: [f64; 3]) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

/// 3D Euclidean cross product.
#[inline]
pub fn cross3(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

/// 3D Euclidean norm.
#[inline]
pub fn norm3(v: [f64; 3]) -> f64 {
    dot3(v, v).sqrt()
}

/// Normalize a finite 3D vector, returning `None` if non-finite or norm `<= 1e-12`.
#[inline]
pub fn normalize3(v: [f64; 3]) -> Option<[f64; 3]> {
    if !v[0].is_finite() || !v[1].is_finite() || !v[2].is_finite() {
        return None;
    }
    let n = norm3(v);
    if n.is_finite() {
        if n > 1.0e-12 {
            Some([v[0] / n, v[1] / n, v[2] / n])
        } else {
            None
        }
    } else {
        // Rescale by the largest component so vectors with |v| > sqrt(f64::MAX) do not
        // overflow `dot3(v, v)` to +Inf and silently normalize to [0.0, 0.0, 0.0].
        let m = v[0].abs().max(v[1].abs()).max(v[2].abs());
        if m <= 0.0 || !m.is_finite() {
            return None;
        }
        let s = [v[0] / m, v[1] / m, v[2] / m];
        let sn = norm3(s);
        (sn.is_finite() && sn > 0.0).then_some([s[0] / sn, s[1] / sn, s[2] / sn])
    }
}

/// Normalize a finite 3D vector, returning `fallback` if non-finite or norm `<= 1e-12`.
#[inline]
pub fn normalize3_or(v: [f64; 3], fallback: [f64; 3]) -> [f64; 3] {
    normalize3(v).unwrap_or(fallback)
}

/// Solve an `N x N` dense linear system `A x = b` via Gaussian elimination with partial pivoting,
/// rejecting pivots with magnitude `< pivot_tol`.
pub fn solve_linear_system_with_tol(
    mut a: Vec<Vec<f64>>,
    mut b: Vec<f64>,
    pivot_tol: f64,
    allow_empty: bool,
) -> Option<Vec<f64>> {
    let n = b.len();
    if n == 0 {
        return if allow_empty { Some(Vec::new()) } else { None };
    }
    if a.len() != n || a.iter().any(|row| row.len() != n) {
        return None;
    }
    for col in 0..n {
        let mut pivot_row = col;
        let mut max_val = a[col][col].abs();
        if !max_val.is_finite() {
            return None;
        }
        for (r, row) in a.iter().enumerate().skip(col + 1) {
            let v = row[col].abs();
            if !v.is_finite() {
                return None;
            }
            if v > max_val {
                max_val = v;
                pivot_row = r;
            }
        }
        if !max_val.is_finite() || max_val < pivot_tol {
            return None;
        }
        if pivot_row != col {
            a.swap(col, pivot_row);
            b.swap(col, pivot_row);
        }
        let pivot = a[col][col];
        for r in (col + 1)..n {
            let factor = a[r][col] / pivot;
            if !factor.is_finite() {
                return None;
            }
            if factor == 0.0 {
                continue;
            }
            a[r][col] = 0.0;
            for c in (col + 1)..n {
                a[r][c] -= factor * a[col][c];
            }
            b[r] -= factor * b[col];
        }
    }
    let mut x = vec![0.0_f64; n];
    for r in (0..n).rev() {
        let mut sum = b[r];
        for c in (r + 1)..n {
            sum -= a[r][c] * x[c];
        }
        let val = sum / a[r][r];
        if !val.is_finite() {
            return None;
        }
        x[r] = val;
    }
    Some(x)
}

/// Solve an `N x N` dense linear system `A x = b` via Gaussian elimination with partial pivoting
/// using a `1e-30` singularity threshold.
#[cfg(test)]
pub fn solve_linear_system(a: Vec<Vec<f64>>, b: Vec<f64>) -> Option<Vec<f64>> {
    solve_linear_system_with_tol(a, b, 1.0e-30, false)
}

/// Solve a stack-allocated `N x N` linear system `A x = b` via Gaussian elimination with partial
/// pivoting, returning `0.0` for singular diagonal entries.
pub fn solve_linear_system_fixed<const N: usize>(
    mut a: [[f64; N]; N],
    mut b: [f64; N],
) -> [f64; N] {
    for col in 0..N {
        let mut pivot_row = col;
        let mut max_abs = a[col][col].abs();
        for (r, row) in a.iter().enumerate().skip(col + 1) {
            let val = row[col].abs();
            if val > max_abs {
                max_abs = val;
                pivot_row = r;
            }
        }
        if max_abs < 1.0e-30 {
            continue;
        }
        if pivot_row != col {
            a.swap(col, pivot_row);
            b.swap(col, pivot_row);
        }
        let pivot = a[col][col];
        for r in (col + 1)..N {
            let factor = a[r][col] / pivot;
            a[r][col] = 0.0;
            for c in (col + 1)..N {
                a[r][c] -= factor * a[col][c];
            }
            b[r] -= factor * b[col];
        }
    }

    let mut x = [0.0_f64; N];
    for r in (0..N).rev() {
        let mut sum = b[r];
        for c in (r + 1)..N {
            sum -= a[r][c] * x[c];
        }
        let diag = a[r][r];
        x[r] = if diag.abs() > 1.0e-30 {
            sum / diag
        } else {
            0.0
        };
    }
    x
}

/// Solve a small `n x n` (`n <= MAX`) linear system on stack-allocated buffers via Gaussian
/// elimination with partial pivoting (zero heap allocations).
pub fn solve_linear_system_small<const MAX: usize>(
    mut a: [[f64; MAX]; MAX],
    mut b: [f64; MAX],
    n: usize,
) -> Option<[f64; MAX]> {
    let mut x = [0.0; MAX];
    if n == 0 {
        return Some(x);
    }
    if n > MAX {
        return None;
    }
    for col in 0..n {
        let mut pivot_row = col;
        let mut pivot_abs = a[col][col].abs();
        for (r, row) in a.iter().enumerate().take(n).skip(col + 1) {
            let v = row[col].abs();
            if v > pivot_abs {
                pivot_abs = v;
                pivot_row = r;
            }
        }
        if pivot_abs < 1.0e-14 || !pivot_abs.is_finite() {
            return None;
        }
        if pivot_row != col {
            a.swap(col, pivot_row);
            b.swap(col, pivot_row);
        }
        let diag = a[col][col];
        for r in (col + 1)..n {
            let factor = a[r][col] / diag;
            a[r][col] = 0.0;
            for c in (col + 1)..n {
                a[r][c] -= factor * a[col][c];
            }
            b[r] -= factor * b[col];
        }
    }
    for i in (0..n).rev() {
        let mut sum = b[i];
        for j in (i + 1)..n {
            sum -= a[i][j] * x[j];
        }
        let val = sum / a[i][i];
        if !val.is_finite() {
            return None;
        }
        x[i] = val;
    }
    Some(x)
}

/// Solve an in-place flat row-major `n x n` linear system `A x = b` via Gaussian elimination
/// with partial pivoting. Returns `false` if singular or invalid dimensions.
pub fn solve_linear_system_flat(n: usize, a: &mut [f64], b: &mut [f64], x: &mut [f64]) -> bool {
    if n == 0 {
        return true;
    }
    if a.len() < n * n || b.len() < n || x.len() < n {
        return false;
    }
    for col in 0..n {
        let mut pivot_row = col;
        let mut pivot_abs = a[col * n + col].abs();
        for row in (col + 1)..n {
            let v = a[row * n + col].abs();
            if v > pivot_abs {
                pivot_abs = v;
                pivot_row = row;
            }
        }
        if !pivot_abs.is_finite() || pivot_abs < 1.0e-18 {
            return false;
        }
        if pivot_row != col {
            for k in col..n {
                a.swap(col * n + k, pivot_row * n + k);
            }
            b.swap(col, pivot_row);
        }
        let diag = a[col * n + col];
        for row in (col + 1)..n {
            let factor = a[row * n + col] / diag;
            if factor == 0.0 {
                continue;
            }
            a[row * n + col] = 0.0;
            let col_off = col * n;
            let row_off = row * n;
            for k in (col + 1)..n {
                a[row_off + k] -= factor * a[col_off + k];
            }
            b[row] -= factor * b[col];
        }
    }
    for row in (0..n).rev() {
        let mut s = b[row];
        let row_off = row * n;
        for k in (row + 1)..n {
            s -= a[row_off + k] * x[k];
        }
        let d = a[row_off + row];
        if !d.is_finite() || d.abs() < 1.0e-18 {
            return false;
        }
        x[row] = s / d;
    }
    true
}

/// Linearly interpolated percentile `p` in `[0, 1]` on a pre-sorted slice.
pub fn sorted_percentile(sorted: &[f64], p: f64) -> f64 {
    if sorted.is_empty() {
        return 0.0;
    }
    if sorted.len() == 1 {
        return sorted[0];
    }
    let idx = p.clamp(0.0, 1.0) * ((sorted.len() - 1) as f64);
    let lo = idx.floor() as usize;
    let hi = (lo + 1).min(sorted.len() - 1);
    let frac = idx - (lo as f64);
    sorted[lo] + (sorted[hi] - sorted[lo]) * frac
}

/// Linearly interpolated percentile `p` in `[0, 1]` on an unsorted slice.
#[allow(dead_code)]
pub fn percentile_unsorted(vals: &[f64], p: f64) -> f64 {
    if vals.is_empty() {
        return 0.0;
    }
    let mut s = vals.to_vec();
    s.sort_by(|a, b| a.total_cmp(b));
    sorted_percentile(&s, p)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_splitmix64_determinism_and_ranges() {
        let mut r1 = SplitMix64::new(42);
        let mut r2 = SplitMix64::new(42);
        for _ in 0..64 {
            assert_eq!(r1.next_u64(), r2.next_u64());
        }
        for _ in 0..256 {
            let u = r1.next_f64();
            assert!((0.0..1.0).contains(&u));
            let g = r1.next_normal();
            assert!(g.is_finite());
        }
        let mut r3 = SplitMix64::new(7);
        let mut r4 = SplitMix64::new(7);
        assert_eq!(r3.next_normal().to_bits(), r4.next_gaussian().to_bits());
    }

    #[test]
    fn test_finite_clamp() {
        assert_eq!(finite_clamp(5.0, 0.0, 10.0, 2.0), 5.0);
        assert_eq!(finite_clamp(-3.0, 0.0, 10.0, 2.0), 0.0);
        assert_eq!(finite_clamp(42.0, 0.0, 10.0, 2.0), 10.0);
        assert_eq!(finite_clamp(f64::NAN, 0.0, 10.0, 2.0), 2.0);
        assert_eq!(finite_clamp(f64::INFINITY, 0.0, 10.0, 99.0), 10.0);
    }

    #[test]
    fn test_vec3_helpers() {
        let x = [1.0, 0.0, 0.0];
        let y = [0.0, 1.0, 0.0];
        assert_eq!(dot3(x, y), 0.0);
        assert_eq!(dot3([1.0, 2.0, 3.0], [4.0, 5.0, 6.0]), 32.0);
        assert_eq!(cross3(x, y), [0.0, 0.0, 1.0]);
        assert!((norm3([3.0, 4.0, 0.0]) - 5.0).abs() < 1e-12);
        assert_eq!(normalize3([0.0, 0.0, 0.0]), None);
        assert_eq!(normalize3([f64::NAN, 1.0, 0.0]), None);
        assert_eq!(normalize3_or([0.0, 0.0, 0.0], [0.0, 0.0, 1.0]), [0.0, 0.0, 1.0]);
        let n = normalize3([3.0, 4.0, 0.0]).unwrap();
        assert!((n[0] - 0.6).abs() < 1e-12 && (n[1] - 0.8).abs() < 1e-12);
        // Huge finite vectors must rescale rather than overflowing norm^2 to +Inf and returning [0,0,0].
        let huge = normalize3([1.0e200, 0.0, 0.0]).unwrap();
        assert_eq!(huge, [1.0, 0.0, 0.0]);
        let diag = normalize3([f64::MAX, f64::MAX, f64::MAX]).unwrap();
        let inv_sqrt3 = 1.0 / 3.0_f64.sqrt();
        assert!(diag.iter().all(|&c| (c - inv_sqrt3).abs() < 1e-15));
        assert_eq!(normalize3([f64::INFINITY, 0.0, 0.0]), None);
    }

    #[test]
    fn test_linear_solvers() {
        // 2x + y = 5, x + 3y = 10 => x = 1, y = 3
        let a = vec![vec![2.0, 1.0], vec![1.0, 3.0]];
        let b = vec![5.0, 10.0];
        let x = solve_linear_system(a.clone(), b.clone()).unwrap();
        assert!((x[0] - 1.0).abs() < 1e-12 && (x[1] - 3.0).abs() < 1e-12);

        let x_fixed = solve_linear_system_fixed([[2.0, 1.0], [1.0, 3.0]], [5.0, 10.0]);
        assert!((x_fixed[0] - 1.0).abs() < 1e-12 && (x_fixed[1] - 3.0).abs() < 1e-12);

        let x_small = solve_linear_system_small::<4>(
            [
                [2.0, 1.0, 0.0, 0.0],
                [1.0, 3.0, 0.0, 0.0],
                [0.0, 0.0, 0.0, 0.0],
                [0.0, 0.0, 0.0, 0.0],
            ],
            [5.0, 10.0, 0.0, 0.0],
            2,
        )
        .unwrap();
        assert!((x_small[0] - 1.0).abs() < 1e-12 && (x_small[1] - 3.0).abs() < 1e-12);

        let mut flat_a = [2.0, 1.0, 1.0, 3.0];
        let mut flat_b = [5.0, 10.0];
        let mut flat_x = [0.0; 2];
        assert!(solve_linear_system_flat(2, &mut flat_a, &mut flat_b, &mut flat_x));
        assert!((flat_x[0] - 1.0).abs() < 1e-12 && (flat_x[1] - 3.0).abs() < 1e-12);

        // Singular matrix returns None / false
        assert!(solve_linear_system(vec![vec![1.0, 2.0], vec![2.0, 4.0]], vec![1.0, 2.0]).is_none());
    }

    #[test]
    fn test_percentiles() {
        assert_eq!(sorted_percentile(&[], 0.5), 0.0);
        assert_eq!(sorted_percentile(&[7.0], 0.5), 7.0);
        let s = [10.0, 20.0, 30.0, 40.0];
        assert!((sorted_percentile(&s, 0.0) - 10.0).abs() < 1e-12);
        assert!((sorted_percentile(&s, 0.5) - 25.0).abs() < 1e-12);
        assert!((sorted_percentile(&s, 1.0) - 40.0).abs() < 1e-12);
        assert!((percentile_unsorted(&[40.0, 10.0, 30.0, 20.0], 0.5) - 25.0).abs() < 1e-12);
    }
}
