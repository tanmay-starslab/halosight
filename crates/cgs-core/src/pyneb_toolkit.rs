//! PyNeb Nebular Diagnostics & Ionic Abundance Studio (Luridiana et al. 2015, A&A 573, A42).
//!
//! Pure-Rust 5-level statistical equilibrium solver for collisionally excited nebular emission
//! lines (`[O III]`, `[N II]`, `[S II]`, `[O II]`, `[Ar IV]`), simultaneous $(T_e, n_e)$
//! diagnostic intersection solver, ionic and total elemental abundances with ionization
//! correction factors (ICFs), diagnostic contour grids, and canonical `run_pyneb.py` script +
//! BibTeX export.

use serde::{Deserialize, Serialize};

/// Planck constant times speed of light in erg cm (h * c).
const HC_ERG_CM: f64 = 1.986_445_857e-16;
/// Boltzmann constant in cm^-1 / K (k_B / (h c)).
const KB_CM1_PER_K: f64 = 0.695_034_800;
/// Collisional de-excitation prefactor 8.629e-6 cm^3 s^-1 K^(1/2).
const COLL_PREFACTOR: f64 = 8.629e-6;
const LN_10: f64 = std::f64::consts::LN_10;

/// Canonical BibTeX citation for PyNeb (Luridiana et al. 2015).
pub const PYNEB_BIBTEX: &str = r#"@ARTICLE{Luridiana2015A&A...573A..42L,
       author = {{Luridiana}, V. and {Morisset}, C. and {Shaw}, R.~A.},
        title = "{PyNeb: a new tool for analyzing emission lines. I. Code description and validation of results}",
      journal = {\aap},
     keywords = {methods: data analysis, atomic data, ISM: abundances, Astrophysics - Astrophysics of Galaxies, Astrophysics - Instrumentation and Methods for Astrophysics},
         year = 2015,
        month = jan,
       volume = {573},
          eid = {A42},
        pages = {A42},
          doi = {10.1051/0004-6361/201323152},
archivePrefix = {arXiv},
       eprint = {1410.6662},
 primaryClass = {astro-ph.GA},
       adsurl = {https://ui.adsabs.harvard.edu/abs/2015A&A...573A..42L},
      adsnote = {Provided by the SAO/NASA Astrophysics Data System}
}"#;

/// Five-level atomic model for collisionally excited nebular ions.
#[derive(Debug, Clone)]
pub struct FiveLevelAtom {
    pub name: &'static str,
    pub elem: &'static str,
    pub spec: u8,
    /// Statistical weights g_i = 2J_i + 1 for levels i = 0..5.
    pub g: [f64; 5],
    /// Level energies in cm^-1 relative to ground state (level 0).
    pub energy_cm1: [f64; 5],
    /// Einstein spontaneous transition probabilities A[j][i] (s^-1) for upper j > lower i.
    pub a_ji: [[f64; 5]; 5],
    /// Effective collision strengths Omega[i][j] (symmetric, upper triangle i < j) at T = 10^4 K.
    pub omega_10k: [[f64; 5]; 5],
    /// Weak temperature power-law exponent alpha where Omega(T) = Omega_10k * (T / 1e4)^alpha.
    pub omega_alpha: f64,
}

/// Temperature-cached statistical-equilibrium matrices for a [`FiveLevelAtom`] at fixed `T_e`.
/// Precomputes the `n_e`-independent radiative and collisional equilibrium rows so each density
/// evaluation reduces to `mat_rad + ne * mat_coll` followed by a 5x5 solve.
struct AtomTempCache<'a> {
    #[cfg(test)]
    atom: &'a FiveLevelAtom,
    #[cfg(not(test))]
    _phantom: std::marker::PhantomData<&'a FiveLevelAtom>,
    mat_rad: [[f64; 5]; 4],
    mat_coll: [[f64; 5]; 4],
}

impl<'a> AtomTempCache<'a> {
    fn new(atom: &'a FiveLevelAtom, te_k: f64) -> Self {
        let te = te_k.clamp(1_000.0, 100_000.0);
        let sqrt_te = te.sqrt();
        let t4_factor = (te * 1.0e-4).powf(atom.omega_alpha);
        let coll_scale = COLL_PREFACTOR * t4_factor / sqrt_te;
        let neg_inv_kt = -1.0 / (KB_CM1_PER_K * te);

        // Factor exp(-(E_j - E_i) / kT) = e_boltz[j] / e_boltz[i] (4 exp calls instead of 10).
        let mut e_boltz = [1.0_f64; 5];
        for k in 1..5 {
            e_boltz[k] = (atom.energy_cm1[k] * neg_inv_kt).exp();
        }

        let mut mat_rad = [[0.0_f64; 5]; 4];
        let mut mat_coll = [[0.0_f64; 5]; 4];
        for i in 0..5 {
            let inv_gi = 1.0 / atom.g[i];
            let inv_eb_i = 1.0 / e_boltz[i];
            for j in (i + 1)..5 {
                let q_down = coll_scale * atom.omega_10k[i][j] / atom.g[j];
                let boltz = if atom.energy_cm1[j] > atom.energy_cm1[i] {
                    e_boltz[j] * inv_eb_i
                } else {
                    1.0
                };
                let q_up = (atom.g[j] * inv_gi) * q_down * boltz;
                let a_down = atom.a_ji[j][i];

                // Transition i -> j (upward collisional): enters row j-1 at col i, leaves row i-1 (if i > 0)
                if j >= 1 {
                    mat_coll[j - 1][i] += q_up;
                }
                if i >= 1 {
                    mat_coll[i - 1][i] -= q_up;
                }
                // Transition j -> i (downward radiative + collisional): enters row i-1 (if i > 0) at col j, leaves row j-1
                if i >= 1 {
                    mat_rad[i - 1][j] += a_down;
                    mat_coll[i - 1][j] += q_down;
                }
                if j >= 1 {
                    mat_rad[j - 1][j] -= a_down;
                    mat_coll[j - 1][j] -= q_down;
                }
            }
        }
        Self {
            #[cfg(test)]
            atom,
            #[cfg(not(test))]
            _phantom: std::marker::PhantomData,
            mat_rad,
            mat_coll,
        }
    }

    #[inline]
    fn level_populations(&self, ne_cm3: f64) -> [f64; 5] {
        let ne = ne_cm3.clamp(1.0e-2, 1.0e9);
        let mut mat = [[0.0_f64; 5]; 5];
        for row in 0..4 {
            for col in 0..5 {
                mat[row][col] = self.mat_rad[row][col] + ne * self.mat_coll[row][col];
            }
        }
        mat[4] = [1.0; 5];
        normalize_populations(solve_5x5(mat, [0.0, 0.0, 0.0, 0.0, 1.0]))
    }

    #[cfg(test)]
    #[inline]
    fn line_ratio(&self, u1: usize, l1: usize, u2: usize, l2: usize, ne_cm3: f64) -> f64 {
        let pops = self.level_populations(ne_cm3);
        let num = pops[u1] * self.atom.a_ji[u1][l1] * (self.atom.energy_cm1[u1] - self.atom.energy_cm1[l1]).max(0.0);
        let den = pops[u2] * self.atom.a_ji[u2][l2] * (self.atom.energy_cm1[u2] - self.atom.energy_cm1[l2]).max(0.0);
        if den > 0.0 { num / den } else { 0.0 }
    }
}

#[inline]
fn normalize_populations(sol: [f64; 5]) -> [f64; 5] {
    let mut out = [0.0_f64; 5];
    let mut sum = 0.0;
    for i in 0..5 {
        out[i] = sol[i].max(0.0);
        sum += out[i];
    }
    if sum > 0.0 {
        let inv_sum = 1.0 / sum;
        for v in &mut out {
            *v *= inv_sum;
        }
    } else {
        out[0] = 1.0;
    }
    out
}

impl FiveLevelAtom {
    /// Solve the 5-level statistical equilibrium equations for fractional level populations n_i
    /// (normalized so sum_i n_i = 1) at electron temperature `te_k` (K) and density `ne_cm3` (cm^-3).
    pub fn level_populations(&self, te_k: f64, ne_cm3: f64) -> [f64; 5] {
        let te = te_k.clamp(1_000.0, 100_000.0);
        let ne = ne_cm3.clamp(1.0e-2, 1.0e9);
        let sqrt_te = te.sqrt();
        let t4_factor = (te * 1.0e-4).powf(self.omega_alpha);
        let coll_scale = COLL_PREFACTOR * t4_factor / sqrt_te;
        let neg_inv_kt = -1.0 / (KB_CM1_PER_K * te);

        let mut e_boltz = [1.0_f64; 5];
        for k in 1..5 {
            e_boltz[k] = (self.energy_cm1[k] * neg_inv_kt).exp();
        }

        // Build equilibrium matrix directly without intermediate 5x5 rate table.
        let mut mat = [[0.0_f64; 5]; 5];
        for i in 0..5 {
            let inv_gi = 1.0 / self.g[i];
            let inv_eb_i = 1.0 / e_boltz[i];
            for j in (i + 1)..5 {
                let q_ji = coll_scale * self.omega_10k[i][j] / self.g[j];
                let boltz = if self.energy_cm1[j] > self.energy_cm1[i] {
                    e_boltz[j] * inv_eb_i
                } else {
                    1.0
                };
                let r_up = ne * (self.g[j] * inv_gi) * q_ji * boltz;
                let r_down = self.a_ji[j][i] + ne * q_ji;

                if j >= 1 {
                    mat[j - 1][i] += r_up;
                    mat[j - 1][j] -= r_down;
                }
                if i >= 1 {
                    mat[i - 1][i] -= r_up;
                    mat[i - 1][j] += r_down;
                }
            }
        }
        mat[4] = [1.0; 5];

        normalize_populations(solve_5x5(mat, [0.0, 0.0, 0.0, 0.0, 1.0]))
    }

    /// Volume emissivity per ion per electron j_{ji}(T_e, n_e) in erg cm^3 s^-1
    /// matching PyNeb's `Atom.getEmissivity(tem, den, lev_i, lev_j)` convention:
    /// j = (n_j / n_e) * A_{ji} * h * nu_{ji}.
    pub fn line_emissivity(&self, upper: usize, lower: usize, te_k: f64, ne_cm3: f64) -> f64 {
        if upper <= lower || upper >= 5 {
            return 0.0;
        }
        let pops = self.level_populations(te_k, ne_cm3);
        self.line_emissivity_from_pops(&pops, upper, lower, ne_cm3)
    }

    #[inline]
    fn line_emissivity_from_pops(
        &self,
        pops: &[f64; 5],
        upper: usize,
        lower: usize,
        ne_cm3: f64,
    ) -> f64 {
        let ne = ne_cm3.clamp(1.0e-2, 1.0e9);
        let delta_e_cm1 = (self.energy_cm1[upper] - self.energy_cm1[lower]).max(0.0);
        let h_nu = HC_ERG_CM * delta_e_cm1;
        (pops[upper] / ne) * self.a_ji[upper][lower] * h_nu
    }

    /// Evaluate the emissivity ratio `j(u1->l1) / j(u2->l2)` with a single 5x5 population solve.
    #[inline]
    fn line_ratio(&self, u1: usize, l1: usize, u2: usize, l2: usize, te_k: f64, ne_cm3: f64) -> f64 {
        let pops = self.level_populations(te_k, ne_cm3);
        let num = pops[u1] * self.a_ji[u1][l1] * (self.energy_cm1[u1] - self.energy_cm1[l1]).max(0.0);
        let den = pops[u2] * self.a_ji[u2][l2] * (self.energy_cm1[u2] - self.energy_cm1[l2]).max(0.0);
        if den > 0.0 { num / den } else { 0.0 }
    }
}

/// Gaussian elimination with partial pivoting for a 5x5 linear system.
fn solve_5x5(mut a: [[f64; 5]; 5], mut b: [f64; 5]) -> [f64; 5] {
    for col in 0..5 {
        let mut pivot_row = col;
        let mut max_abs = a[col][col].abs();
        for (r, row) in a.iter().enumerate().skip(col + 1) {
            let v = row[col].abs();
            if v > max_abs {
                max_abs = v;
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
        let inv_pivot = 1.0 / a[col][col];
        for r in (col + 1)..5 {
            let factor = a[r][col] * inv_pivot;
            a[r][col] = 0.0;
            for c in (col + 1)..5 {
                a[r][c] -= factor * a[col][c];
            }
            b[r] -= factor * b[col];
        }
    }
    let mut x = [0.0_f64; 5];
    for r in (0..5).rev() {
        let mut sum = b[r];
        for c in (r + 1)..5 {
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

const fn atom_o3_const() -> FiveLevelAtom {
    let mut a = [[0.0; 5]; 5];
    // 0: 3P0, 1: 3P1, 2: 3P2, 3: 1D2, 4: 1S0
    a[1][0] = 2.61e-5;
    a[2][1] = 9.76e-5;
    a[3][1] = 6.79e-3; // 4959 A
    a[3][2] = 2.02e-2; // 5007 A
    a[4][1] = 2.26e-1; // 2321 A
    a[4][2] = 7.10e-4;
    a[4][3] = 1.685; // 4363 A

    let mut om = [[0.0; 5]; 5];
    om[0][1] = 0.55;
    om[0][2] = 0.27;
    om[1][2] = 1.29;
    om[0][3] = 0.254;
    om[1][3] = 0.762;
    om[2][3] = 1.270;
    om[0][4] = 0.032;
    om[1][4] = 0.096;
    om[2][4] = 0.160;
    om[3][4] = 0.58;

    FiveLevelAtom {
        name: "[O III]",
        elem: "O",
        spec: 3,
        g: [1.0, 3.0, 5.0, 5.0, 1.0],
        energy_cm1: [0.0, 113.178, 306.174, 20_273.27, 43_185.74],
        a_ji: a,
        omega_10k: om,
        omega_alpha: 0.08,
    }
}

const fn atom_n2_const() -> FiveLevelAtom {
    let mut a = [[0.0; 5]; 5];
    // 0: 3P0, 1: 3P1, 2: 3P2, 3: 1D2, 4: 1S0
    a[1][0] = 2.08e-6;
    a[2][1] = 7.46e-6;
    a[3][1] = 9.84e-4; // 6548 A
    a[3][2] = 2.91e-3; // 6584 A
    a[4][1] = 3.23e-2; // 3063 A
    a[4][2] = 1.26e-4;
    a[4][3] = 1.17; // 5755 A

    let mut om = [[0.0; 5]; 5];
    om[0][1] = 0.41;
    om[0][2] = 0.28;
    om[1][2] = 1.15;
    om[0][3] = 0.295;
    om[1][3] = 0.885;
    om[2][3] = 1.475;
    om[0][4] = 0.036;
    om[1][4] = 0.108;
    om[2][4] = 0.180;
    om[3][4] = 0.72;

    FiveLevelAtom {
        name: "[N II]",
        elem: "N",
        spec: 2,
        g: [1.0, 3.0, 5.0, 5.0, 1.0],
        energy_cm1: [0.0, 48.7, 130.8, 15_316.2, 32_688.8],
        a_ji: a,
        omega_10k: om,
        omega_alpha: 0.05,
    }
}

const fn atom_s2_const() -> FiveLevelAtom {
    let mut a = [[0.0; 5]; 5];
    // 0: 4S3/2, 1: 2D3/2, 2: 2D5/2, 3: 2P1/2, 4: 2P3/2
    a[1][0] = 6.84e-4; // 6731 A
    a[2][0] = 2.02e-4; // 6716 A
    a[2][1] = 3.35e-7;
    a[3][0] = 7.75e-2; // 4076 A
    a[3][1] = 1.33e-1;
    a[3][2] = 6.82e-2;
    a[4][0] = 1.92e-1; // 4069 A
    a[4][1] = 1.33e-1;
    a[4][2] = 1.57e-1;
    a[4][3] = 1.03e-6;

    let mut om = [[0.0; 5]; 5];
    om[0][1] = 2.76;
    om[0][2] = 4.14;
    om[1][2] = 7.47;
    om[0][3] = 0.80;
    om[0][4] = 1.60;
    om[1][3] = 1.85;
    om[1][4] = 3.20;
    om[2][3] = 2.30;
    om[2][4] = 4.90;
    om[3][4] = 2.10;

    FiveLevelAtom {
        name: "[S II]",
        elem: "S",
        spec: 2,
        g: [4.0, 4.0, 6.0, 2.0, 4.0],
        energy_cm1: [0.0, 14_852.9, 14_884.7, 24_524.8, 24_571.5],
        a_ji: a,
        omega_10k: om,
        omega_alpha: -0.05,
    }
}

const fn atom_o2_const() -> FiveLevelAtom {
    let mut a = [[0.0; 5]; 5];
    // 0: 4S3/2, 1: 2D5/2, 2: 2D3/2, 3: 2P3/2, 4: 2P1/2
    a[1][0] = 3.06e-5; // 3729 A
    a[2][0] = 1.59e-4; // 3726 A
    a[2][1] = 1.20e-7;
    a[3][0] = 5.64e-2; // 2470 A
    a[3][1] = 1.15e-1; // 7320 A
    a[3][2] = 6.14e-2; // 7330 A
    a[4][0] = 2.32e-2;
    a[4][1] = 6.15e-2;
    a[4][2] = 1.00e-1;

    let mut om = [[0.0; 5]; 5];
    om[0][1] = 0.801;
    om[0][2] = 0.534;
    om[1][2] = 1.17;
    om[0][3] = 0.273;
    om[0][4] = 0.137;
    om[1][3] = 0.72;
    om[1][4] = 0.29;
    om[2][3] = 0.41;
    om[2][4] = 0.28;
    om[3][4] = 0.29;

    FiveLevelAtom {
        name: "[O II]",
        elem: "O",
        spec: 2,
        g: [4.0, 6.0, 4.0, 4.0, 2.0],
        energy_cm1: [0.0, 26_810.55, 26_830.57, 40_468.01, 40_470.00],
        a_ji: a,
        omega_10k: om,
        omega_alpha: 0.02,
    }
}

const fn atom_ar4_const() -> FiveLevelAtom {
    let mut a = [[0.0; 5]; 5];
    // 0: 4S3/2, 1: 2D3/2, 2: 2D5/2, 3: 2P1/2, 4: 2P3/2
    a[1][0] = 2.23e-2; // 4740 A
    a[2][0] = 1.77e-3; // 4711 A
    a[2][1] = 1.48e-5;
    a[3][0] = 1.13;
    a[3][1] = 1.38;
    a[3][2] = 0.70;
    a[4][0] = 2.55;
    a[4][1] = 1.56;
    a[4][2] = 2.13;

    let mut om = [[0.0; 5]; 5];
    om[0][1] = 0.56;
    om[0][2] = 0.84;
    om[1][2] = 3.10;
    om[0][3] = 0.18;
    om[0][4] = 0.36;
    om[1][3] = 0.65;
    om[1][4] = 1.15;
    om[2][3] = 0.80;
    om[2][4] = 1.75;
    om[3][4] = 0.90;

    FiveLevelAtom {
        name: "[Ar IV]",
        elem: "Ar",
        spec: 4,
        g: [4.0, 4.0, 6.0, 2.0, 4.0],
        energy_cm1: [0.0, 21_090.4, 21_219.4, 34_855.5, 35_032.7],
        a_ji: a,
        omega_10k: om,
        omega_alpha: -0.04,
    }
}

static ATOM_O3: FiveLevelAtom = atom_o3_const();
static ATOM_N2: FiveLevelAtom = atom_n2_const();
static ATOM_S2: FiveLevelAtom = atom_s2_const();
static ATOM_O2: FiveLevelAtom = atom_o2_const();
static ATOM_AR4: FiveLevelAtom = atom_ar4_const();

/// Standard PyNeb atomic dataset for `[O III]` (Storey et al. 2014; Froese Fischer & Tachiev 2004).
pub fn atom_o3() -> FiveLevelAtom {
    ATOM_O3.clone()
}

/// Standard PyNeb atomic dataset for `[N II]` (Tayal 2011; Froese Fischer & Tachiev 2004).
pub fn atom_n2() -> FiveLevelAtom {
    ATOM_N2.clone()
}

/// Standard PyNeb atomic dataset for `[S II]` (Tayal & Zatsarinny 2010; Podobedova et al. 2009).
pub fn atom_s2() -> FiveLevelAtom {
    ATOM_S2.clone()
}

/// Standard PyNeb atomic dataset for `[O II]` (Kisielius et al. 2009; Zeippen 1982).
pub fn atom_o2() -> FiveLevelAtom {
    ATOM_O2.clone()
}

/// Standard PyNeb atomic dataset for `[Ar IV]` (Ramsbottom & Bell 1997; Mendoza & Zeippen 1982).
pub fn atom_ar4() -> FiveLevelAtom {
    ATOM_AR4.clone()
}

/// Case B H-beta volume emissivity j_{Hbeta}(T_e, n_e) in erg cm^3 s^-1
/// (Storey & Hummer 1995 / Osterbrock & Ferland 2006).
pub fn hbeta_emissivity(te_k: f64, ne_cm3: f64) -> f64 {
    let t4 = te_k.clamp(1_000.0, 100_000.0) * 1.0e-4;
    let log_ne = ne_cm3.clamp(1.0, 1.0e8).log10();
    let ne_corr = 1.0 + 0.008 * (log_ne - 2.0);
    1.238e-25 * t4.powf(-0.874) * ne_corr.clamp(0.92, 1.12)
}

/// Evaluate the 5 supported nebular diagnostic line ratios at `(te_k, ne_cm3)` using a single 5x5 solve.
pub fn ratio_o3_4363_5007(te_k: f64, ne_cm3: f64) -> f64 {
    ATOM_O3.line_ratio(4, 3, 3, 2, te_k, ne_cm3)
}

pub fn ratio_n2_5755_6584(te_k: f64, ne_cm3: f64) -> f64 {
    ATOM_N2.line_ratio(4, 3, 3, 2, te_k, ne_cm3)
}

pub fn ratio_s2_6716_6731(te_k: f64, ne_cm3: f64) -> f64 {
    ATOM_S2.line_ratio(2, 0, 1, 0, te_k, ne_cm3)
}

pub fn ratio_o2_3729_3726(te_k: f64, ne_cm3: f64) -> f64 {
    ATOM_O2.line_ratio(1, 0, 2, 0, te_k, ne_cm3)
}

pub fn ratio_ar4_4711_4740(te_k: f64, ne_cm3: f64) -> f64 {
    ATOM_AR4.line_ratio(2, 0, 1, 0, te_k, ne_cm3)
}

/// Supported temperature diagnostic identifiers.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TempDiagnostic {
    Oiii4363_5007,
    Nii5755_6584,
}

impl TempDiagnostic {
    pub fn label(self) -> &'static str {
        match self {
            Self::Oiii4363_5007 => "[O III] 4363/5007",
            Self::Nii5755_6584 => "[N II] 5755/6584",
        }
    }

    pub fn pyneb_key(self) -> &'static str {
        match self {
            Self::Oiii4363_5007 => "[OIII] 4363/5007",
            Self::Nii5755_6584 => "[NII] 5755/6584",
        }
    }

    pub fn evaluate(self, te_k: f64, ne_cm3: f64) -> f64 {
        match self {
            Self::Oiii4363_5007 => ratio_o3_4363_5007(te_k, ne_cm3),
            Self::Nii5755_6584 => ratio_n2_5755_6584(te_k, ne_cm3),
        }
    }
}

/// Supported density diagnostic identifiers.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DensityDiagnostic {
    Sii6716_6731,
    Oii3729_3726,
    Ariv4711_4740,
}

impl DensityDiagnostic {
    pub fn label(self) -> &'static str {
        match self {
            Self::Sii6716_6731 => "[S II] 6716/6731",
            Self::Oii3729_3726 => "[O II] 3729/3726",
            Self::Ariv4711_4740 => "[Ar IV] 4711/4740",
        }
    }

    pub fn pyneb_key(self) -> &'static str {
        match self {
            Self::Sii6716_6731 => "[SII] 6731/6716",
            Self::Oii3729_3726 => "[OII] 3726/3729",
            Self::Ariv4711_4740 => "[ArIV] 4740/4711",
        }
    }

    pub fn evaluate(self, te_k: f64, ne_cm3: f64) -> f64 {
        match self {
            Self::Sii6716_6731 => ratio_s2_6716_6731(te_k, ne_cm3),
            Self::Oii3729_3726 => ratio_o2_3729_3726(te_k, ne_cm3),
            Self::Ariv4711_4740 => ratio_ar4_4711_4740(te_k, ne_cm3),
        }
    }
}

/// Solve `diag.evaluate(te, ne) == target_ratio` for `te` in `[2500, 45000]` K at fixed `ne`.
/// Since auroral/nebular temperature ratios are strictly monotonically increasing with `T_e`,
/// bisection is unconditionally convergent.
pub fn solve_te_at_ne(diag: TempDiagnostic, target_ratio: f64, ne_cm3: f64) -> Option<f64> {
    if !target_ratio.is_finite() || target_ratio <= 0.0 {
        return None;
    }
    let atom = match diag {
        TempDiagnostic::Oiii4363_5007 => &ATOM_O3,
        TempDiagnostic::Nii5755_6584 => &ATOM_N2,
    };
    let ratio_pref = (atom.a_ji[4][3] * (atom.energy_cm1[4] - atom.energy_cm1[3]).max(0.0))
        / (atom.a_ji[3][2] * (atom.energy_cm1[3] - atom.energy_cm1[2]).max(0.0));
    let eval_ratio = |te: f64| -> f64 {
        let pops = atom.level_populations(te, ne_cm3);
        if pops[3] > 0.0 {
            (pops[4] / pops[3]) * ratio_pref
        } else {
            0.0
        }
    };
    let mut lo = 2_500.0_f64;
    let mut hi = 45_000.0_f64;
    let r_lo = eval_ratio(lo);
    let r_hi = eval_ratio(hi);
    if target_ratio <= r_lo {
        return Some(lo);
    }
    if target_ratio >= r_hi {
        return Some(hi);
    }
    for _ in 0..48 {
        let mid = 0.5 * (lo + hi);
        if eval_ratio(mid) < target_ratio {
            lo = mid;
        } else {
            hi = mid;
        }
    }
    Some(0.5 * (lo + hi))
}

/// Solve `diag.evaluate(te, ne) == target_ratio` for `log10(ne)` in `[0.5, 6.5]` at fixed `te`.
/// Since `[S II] 6716/6731`, `[O II] 3729/3726`, and `[Ar IV] 4711/4740` are monotonically
/// decreasing with `n_e`, geometric bisection in `n_e` is unconditionally convergent.
pub fn solve_ne_at_te(diag: DensityDiagnostic, target_ratio: f64, te_k: f64) -> Option<f64> {
    if !target_ratio.is_finite() || target_ratio <= 0.0 {
        return None;
    }
    let (atom, u1, l1, u2, l2) = match diag {
        DensityDiagnostic::Sii6716_6731 => (&ATOM_S2, 2, 0, 1, 0),
        DensityDiagnostic::Oii3729_3726 => (&ATOM_O2, 1, 0, 2, 0),
        DensityDiagnostic::Ariv4711_4740 => (&ATOM_AR4, 2, 0, 1, 0),
    };
    let cache = AtomTempCache::new(atom, te_k);
    let ratio_pref = (atom.a_ji[u1][l1] * (atom.energy_cm1[u1] - atom.energy_cm1[l1]).max(0.0))
        / (atom.a_ji[u2][l2] * (atom.energy_cm1[u2] - atom.energy_cm1[l2]).max(0.0));
    let eval_ratio = |ne: f64| -> f64 {
        let pops = cache.level_populations(ne);
        if pops[u2] > 0.0 {
            (pops[u1] / pops[u2]) * ratio_pref
        } else {
            0.0
        }
    };
    let mut ne_lo = (LN_10 * 0.5_f64).exp(); // 3.16 cm^-3
    let mut ne_hi = (LN_10 * 6.5_f64).exp(); // 3.16e6 cm^-3
    let r_lo = eval_ratio(ne_lo);
    let r_hi = eval_ratio(ne_hi);
    if target_ratio >= r_lo {
        return Some(ne_lo);
    }
    if target_ratio <= r_hi {
        return Some(ne_hi);
    }
    for _ in 0..48 {
        let ne_mid = (ne_lo * ne_hi).sqrt();
        if eval_ratio(ne_mid) > target_ratio {
            ne_lo = ne_mid;
        } else {
            ne_hi = ne_mid;
        }
    }
    Some((ne_lo * ne_hi).sqrt())
}

/// Solve simultaneous `(T_e, n_e)` intersection for a temperature diagnostic and a density
/// diagnostic (analogous to `pn.Diagnostics().getCrossTemDen()`).
pub fn solve_cross_tem_den(
    t_diag: TempDiagnostic,
    t_ratio: f64,
    d_diag: DensityDiagnostic,
    d_ratio: f64,
) -> Option<(f64, f64, usize)> {
    let mut log_ne = 2.0_f64;
    let mut ne = 100.0_f64;
    let mut te = 10_000.0_f64;
    for iter in 1..=40 {
        let next_te = solve_te_at_ne(t_diag, t_ratio, ne)?;
        let next_ne = solve_ne_at_te(d_diag, d_ratio, next_te)?;
        let next_log_ne = next_ne.log10();
        let rel_te = (next_te - te).abs() / next_te.max(1.0);
        let rel_ne = (next_log_ne - log_ne).abs();
        te = 0.75 * next_te + 0.25 * te;
        log_ne = 0.75 * next_log_ne + 0.25 * log_ne;
        ne = (LN_10 * log_ne).exp();
        if rel_te < 1.0e-5 && rel_ne < 1.0e-5 {
            return Some((next_te, next_ne, iter));
        }
    }
    Some((te, ne, 40))
}

/// Execution engine selection for the Dual-Engine PyNeb toolkit.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PynebEngineMode {
    /// Pure-Rust 5-level statistical equilibrium solver (default, instant, zero dependencies).
    #[default]
    NativeRust,
    /// Optional local Python `pyneb` bridge with automatic fallback to `NativeRust`.
    ExternalPyneb,
}

/// Availability probe response for `GET /api/toolkits/pyneb/status`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PynebExternalEngineStatus {
    pub available: bool,
    pub python_executable: Option<String>,
    pub pyneb_version: Option<String>,
    pub default_engine: String,
    pub message: String,
}

/// Sanitize a floating-point input so non-finite or out-of-range values never produce NaN/Inf.
fn sanitize_finite(val: f64, min: f64, max: f64, fallback: f64) -> f64 {
    if val.is_finite() {
        val.clamp(min, max)
    } else {
        fallback.clamp(min, max)
    }
}

/// Sanitize preset identifier for safe inclusion in generated scripts.
fn sanitize_preset_label(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
        .take(32)
        .collect();
    if cleaned.is_empty() {
        "custom".to_string()
    } else {
        cleaned
    }
}

/// Request payload for `POST /api/toolkits/pyneb/run`.
#[derive(Debug, Clone, Serialize)]
pub struct PynebToolkitRequest {
    /// Optional preset name (`orion`, `izw18`, `ngc7027`, `m101_ngc5471`, `custom`).
    pub preset: String,
    /// Execution engine preference (`native_rust` or `external_pyneb`).
    pub engine_mode: PynebEngineMode,
    /// Primary temperature diagnostic for cross-intersection.
    pub primary_temp_diag: TempDiagnostic,
    /// Primary density diagnostic for cross-intersection.
    pub primary_density_diag: DensityDiagnostic,
    /// Observed de-reddened diagnostic line ratios.
    pub ratio_o3_4363_5007: f64,
    pub ratio_n2_5755_6584: f64,
    pub ratio_s2_6716_6731: f64,
    pub ratio_o2_3729_3726: f64,
    pub ratio_ar4_4711_4740: f64,
    /// De-reddened line intensities normalized to H-beta = 1.0.
    pub flux_o3_5007_hb: f64,
    pub flux_o2_3727_hb: f64,
    pub flux_n2_6584_hb: f64,
    pub flux_s2_6724_hb: f64,
    /// Optional He II 4686 / H-beta ratio for high-excitation O ICF correction (default 0.0).
    pub flux_he2_4686_hb: f64,
    /// Grid resolution for contour curves (clamped 16..=64).
    pub grid_points: usize,
}

/// Known preset names accepted by `PynebToolkitRequest`.
pub const PYNEB_KNOWN_PRESETS: &[&str] = &["orion", "izw18", "ngc7027", "m101_ngc5471", "custom"];

#[derive(Deserialize)]
struct PynebToolkitRequestPartial {
    preset: Option<String>,
    engine_mode: Option<String>,
    prefer_upstream: Option<bool>,
    primary_temp_diag: Option<TempDiagnostic>,
    primary_density_diag: Option<DensityDiagnostic>,
    ratio_o3_4363_5007: Option<f64>,
    ratio_n2_5755_6584: Option<f64>,
    ratio_s2_6716_6731: Option<f64>,
    ratio_o2_3729_3726: Option<f64>,
    ratio_ar4_4711_4740: Option<f64>,
    flux_o3_5007_hb: Option<f64>,
    flux_o2_3727_hb: Option<f64>,
    flux_n2_6584_hb: Option<f64>,
    flux_s2_6724_hb: Option<f64>,
    flux_he2_4686_hb: Option<f64>,
    grid_points: Option<usize>,
}

impl<'de> Deserialize<'de> for PynebToolkitRequest {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: serde::Deserializer<'de>,
    {
        let p = PynebToolkitRequestPartial::deserialize(deserializer)?;
        let preset_id = p.preset.unwrap_or_else(default_preset);
        let mut req = Self::preset(&preset_id);
        // Preserve caller-supplied preset string (including "custom" or unknown names so server
        // validation can reject invalid preset IDs cleanly).
        req.preset = preset_id;
        let normalized_mode = match p.engine_mode.as_deref() {
            Some(raw) => {
                let m = raw.trim().to_ascii_lowercase();
                match m.as_str() {
                    "native_rust" | "preview" => Some(PynebEngineMode::NativeRust),
                    "external_pyneb" | "upstream" | "external_bridge" => {
                        Some(PynebEngineMode::ExternalPyneb)
                    }
                    "auto" => None,
                    _ => {
                        return Err(serde::de::Error::custom(format!(
                            "unknown engine_mode '{raw}'; expected native_rust, external_pyneb, upstream, preview, or auto"
                        )));
                    }
                }
            }
            None => None,
        };
        if let Some(mode) = normalized_mode {
            req.engine_mode = mode;
        } else if let Some(prefer) = p.prefer_upstream {
            req.engine_mode = if prefer {
                PynebEngineMode::ExternalPyneb
            } else {
                PynebEngineMode::NativeRust
            };
        }
        if let Some(v) = p.primary_temp_diag {
            req.primary_temp_diag = v;
        }
        if let Some(v) = p.primary_density_diag {
            req.primary_density_diag = v;
        }
        if let Some(v) = p.ratio_o3_4363_5007 {
            req.ratio_o3_4363_5007 = v;
        }
        if let Some(v) = p.ratio_n2_5755_6584 {
            req.ratio_n2_5755_6584 = v;
        }
        if let Some(v) = p.ratio_s2_6716_6731 {
            req.ratio_s2_6716_6731 = v;
        }
        if let Some(v) = p.ratio_o2_3729_3726 {
            req.ratio_o2_3729_3726 = v;
        }
        if let Some(v) = p.ratio_ar4_4711_4740 {
            req.ratio_ar4_4711_4740 = v;
        }
        if let Some(v) = p.flux_o3_5007_hb {
            req.flux_o3_5007_hb = v;
        }
        if let Some(v) = p.flux_o2_3727_hb {
            req.flux_o2_3727_hb = v;
        }
        if let Some(v) = p.flux_n2_6584_hb {
            req.flux_n2_6584_hb = v;
        }
        if let Some(v) = p.flux_s2_6724_hb {
            req.flux_s2_6724_hb = v;
        }
        if let Some(v) = p.flux_he2_4686_hb {
            req.flux_he2_4686_hb = v;
        }
        if let Some(v) = p.grid_points {
            req.grid_points = v;
        }
        Ok(req)
    }
}

fn default_preset() -> String {
    "orion".to_string()
}
fn default_r_o3() -> f64 {
    0.0036
}
fn default_r_n2() -> f64 {
    0.0115
}
fn default_r_s2() -> f64 {
    0.66
}
fn default_r_o2() -> f64 {
    0.62
}
fn default_r_ar4() -> f64 {
    1.15
}
fn default_i_o3_5007() -> f64 {
    3.42
}
fn default_i_o2_3727() -> f64 {
    1.28
}
fn default_i_n2_6584() -> f64 {
    0.58
}
fn default_i_s2_6724() -> f64 {
    0.11
}

impl Default for PynebToolkitRequest {
    fn default() -> Self {
        Self::preset("orion")
    }
}

impl PynebToolkitRequest {
    /// Returns true if `id` is a supported benchmark preset or `"custom"`.
    pub fn is_known_preset(id: &str) -> bool {
        PYNEB_KNOWN_PRESETS.contains(&id)
    }

    /// Construct a validated astrophysical benchmark preset.
    pub fn preset(id: &str) -> Self {
        match id {
            "izw18" => Self {
                preset: "izw18".to_string(),
                engine_mode: PynebEngineMode::NativeRust,
                primary_temp_diag: TempDiagnostic::Oiii4363_5007,
                primary_density_diag: DensityDiagnostic::Sii6716_6731,
                ratio_o3_4363_5007: 0.0285,
                ratio_n2_5755_6584: 0.0290,
                ratio_s2_6716_6731: 1.28,
                ratio_o2_3729_3726: 1.32,
                ratio_ar4_4711_4740: 1.34,
                flux_o3_5007_hb: 2.15,
                flux_o2_3727_hb: 0.36,
                flux_n2_6584_hb: 0.012,
                flux_s2_6724_hb: 0.035,
                flux_he2_4686_hb: 0.02,
                grid_points: 36,
            },
            "ngc7027" => Self {
                preset: "ngc7027".to_string(),
                engine_mode: PynebEngineMode::NativeRust,
                primary_temp_diag: TempDiagnostic::Oiii4363_5007,
                primary_density_diag: DensityDiagnostic::Ariv4711_4740,
                ratio_o3_4363_5007: 0.0175,
                ratio_n2_5755_6584: 0.0245,
                ratio_s2_6716_6731: 0.50,
                ratio_o2_3729_3726: 0.43,
                ratio_ar4_4711_4740: 0.58,
                flux_o3_5007_hb: 11.4,
                flux_o2_3727_hb: 0.48,
                flux_n2_6584_hb: 0.92,
                flux_s2_6724_hb: 0.065,
                flux_he2_4686_hb: 0.42,
                grid_points: 36,
            },
            "m101_ngc5471" => Self {
                preset: "m101_ngc5471".to_string(),
                engine_mode: PynebEngineMode::NativeRust,
                primary_temp_diag: TempDiagnostic::Oiii4363_5007,
                primary_density_diag: DensityDiagnostic::Oii3729_3726,
                ratio_o3_4363_5007: 0.0128,
                ratio_n2_5755_6584: 0.0185,
                ratio_s2_6716_6731: 1.24,
                ratio_o2_3729_3726: 1.26,
                ratio_ar4_4711_4740: 1.32,
                flux_o3_5007_hb: 6.45,
                flux_o2_3727_hb: 1.12,
                flux_n2_6584_hb: 0.095,
                flux_s2_6724_hb: 0.145,
                flux_he2_4686_hb: 0.0,
                grid_points: 36,
            },
            _ => Self {
                preset: "orion".to_string(),
                engine_mode: PynebEngineMode::NativeRust,
                primary_temp_diag: TempDiagnostic::Oiii4363_5007,
                primary_density_diag: DensityDiagnostic::Sii6716_6731,
                ratio_o3_4363_5007: default_r_o3(),
                ratio_n2_5755_6584: default_r_n2(),
                ratio_s2_6716_6731: default_r_s2(),
                ratio_o2_3729_3726: default_r_o2(),
                ratio_ar4_4711_4740: default_r_ar4(),
                flux_o3_5007_hb: default_i_o3_5007(),
                flux_o2_3727_hb: default_i_o2_3727(),
                flux_n2_6584_hb: default_i_n2_6584(),
                flux_s2_6724_hb: default_i_s2_6724(),
                flux_he2_4686_hb: 0.0,
                grid_points: 36,
            },
        }
    }
}

/// A single diagnostic locus curve in the `(log10 n_e, T_e)` plane.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiagnosticCurve {
    pub id: String,
    pub label: String,
    pub kind: String,
    pub observed_ratio: f64,
    pub log_ne: Vec<f64>,
    pub te_k: Vec<f64>,
}

/// A pairwise `(T_e, n_e)` intersection solution.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CrossIntersection {
    pub temp_diag: String,
    pub density_diag: String,
    pub te_k: f64,
    pub ne_cm3: f64,
    pub log_ne: f64,
    pub iterations: usize,
    pub is_primary: bool,
}

/// Computed ionic abundance entry.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IonicAbundanceRow {
    pub ion: String,
    pub line_label: String,
    pub flux_over_hb: f64,
    pub te_used_k: f64,
    pub ne_used_cm3: f64,
    pub emissivity_ratio: f64,
    pub abundance_x_over_h: f64,
    pub log12_x_over_h: f64,
}

/// Total elemental abundance summary with ICFs.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TotalAbundanceSummary {
    pub o_plus_over_h: f64,
    pub o_2plus_over_h: f64,
    pub n_plus_over_h: f64,
    pub s_plus_over_h: f64,
    pub icf_o: f64,
    pub icf_n: f64,
    pub icf_s: f64,
    pub o_over_h: f64,
    pub log12_o_h: f64,
    pub n_over_h: f64,
    pub log12_n_h: f64,
    pub log_n_over_o: f64,
    pub s_over_h: f64,
    pub log12_s_h: f64,
    pub z_over_z_solar: f64,
}

/// Complete response from `run_pyneb_toolkit`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PynebToolkitResponse {
    pub preset: String,
    pub engine_used: String,
    #[serde(default)]
    pub external_engine_note: Option<String>,
    /// PyNeb version when it solved the primary intersection.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub upstream_version: Option<String>,
    pub te_primary_k: f64,
    pub ne_primary_cm3: f64,
    pub log_ne_primary: f64,
    pub te_high_k: f64,
    pub te_low_k: f64,
    pub intersections: Vec<CrossIntersection>,
    pub curves: Vec<DiagnosticCurve>,
    pub ionic_abundances: Vec<IonicAbundanceRow>,
    pub total_abundances: TotalAbundanceSummary,
    pub run_pyneb_py: String,
    pub bibtex: String,
}

/// Generate the canonical standalone `run_pyneb.py` script using `pn.Atom` and
/// `pn.Diagnostics.getCrossTemDen`.
pub fn generate_run_pyneb_script(req: &PynebToolkitRequest, te_k: f64, ne_cm3: f64) -> String {
    let preset = sanitize_preset_label(&req.preset);
    let r_o3 = sanitize_finite(req.ratio_o3_4363_5007, 1e-5, 1.0, default_r_o3());
    let r_n2 = sanitize_finite(req.ratio_n2_5755_6584, 1e-5, 1.0, default_r_n2());
    let r_s2 = sanitize_finite(req.ratio_s2_6716_6731, 0.1, 2.0, default_r_s2());
    let r_o2 = sanitize_finite(req.ratio_o2_3729_3726, 0.1, 2.0, default_r_o2());
    let r_ar4 = sanitize_finite(req.ratio_ar4_4711_4740, 0.05, 2.0, default_r_ar4());
    let i_o3 = sanitize_finite(req.flux_o3_5007_hb, 1e-6, 1e4, default_i_o3_5007());
    let i_o2 = sanitize_finite(req.flux_o2_3727_hb, 1e-6, 1e4, default_i_o2_3727());
    let i_n2 = sanitize_finite(req.flux_n2_6584_hb, 1e-6, 1e4, default_i_n2_6584());
    let i_s2 = sanitize_finite(req.flux_s2_6724_hb, 1e-6, 1e4, default_i_s2_6724());
    let i_he2 = sanitize_finite(req.flux_he2_4686_hb, 0.0, 1e3, 0.0);
    let te_safe = sanitize_finite(te_k, 1_000.0, 100_000.0, 10_000.0);
    let ne_safe = sanitize_finite(ne_cm3, 1.0, 1.0e8, 100.0);

    let t_key = req.primary_temp_diag.pyneb_key();
    let d_key = req.primary_density_diag.pyneb_key();
    let t_val = match req.primary_temp_diag {
        TempDiagnostic::Oiii4363_5007 => r_o3,
        TempDiagnostic::Nii5755_6584 => r_n2,
    };
    // PyNeb's canonical density keys are 6731/6716, 3726/3729, 4740/4711 (reciprocals of our ratios).
    let d_val_pyneb = match req.primary_density_diag {
        DensityDiagnostic::Sii6716_6731 => 1.0 / r_s2.max(1e-6),
        DensityDiagnostic::Oii3729_3726 => 1.0 / r_o2.max(1e-6),
        DensityDiagnostic::Ariv4711_4740 => 1.0 / r_ar4.max(1e-6),
    };
    let (te_high_expr, te_low_expr) = match req.primary_temp_diag {
        TempDiagnostic::Oiii4363_5007 => (
            "tem if np.isfinite(tem) else te_o3",
            "te_n2 if np.isfinite(te_n2) else 0.7 * te_high + 3000.0",
        ),
        TempDiagnostic::Nii5755_6584 => (
            "te_o3 if np.isfinite(te_o3) else tem",
            "tem if np.isfinite(tem) else (te_n2 if np.isfinite(te_n2) else 0.7 * te_high + 3000.0)",
        ),
    };

    format!(
        r#"#!/usr/bin/env python3
"""Canonical PyNeb Nebular Diagnostics & Ionic Abundance Script.
Reference: Luridiana, Morisset & Shaw (2015), A&A 573, A42.
Generated by HaloSight PyNeb Studio (preset={preset}).
"""

import numpy as np
import pyneb as pn

# 1. Initialize 5-level atomic models
O3 = pn.Atom("O", 3)
N2 = pn.Atom("N", 2)
S2 = pn.Atom("S", 2)
O2 = pn.Atom("O", 2)
Ar4 = pn.Atom("Ar", 4)

# 2. Simultaneous (T_e, n_e) cross-diagnostic intersection
diags = pn.Diagnostics()
tem, den = diags.getCrossTemDen(
    diag_tem="{t_key}",
    diag_den="{d_key}",
    value_tem={t_val:.6},
    value_den={d_val_pyneb:.6},
)
print(f"Cross-intersection ({t_key} vs {d_key}): T_e = {{tem:.1f}} K, n_e = {{den:.1f}} cm^-3")
print(f"HaloSight reference solver: T_e = {te_safe:.1} K, n_e = {ne_safe:.1} cm^-3")

# 3. Evaluate additional diagnostic curves and two-zone temperatures
te_o3 = O3.getTemDen(int_ratio={r_o3:.6}, den=den, wave1=4363, wave2=5007)
te_n2 = N2.getTemDen(int_ratio={r_n2:.6}, den=den, wave1=5755, wave2=6584)
ne_o2 = O2.getTemDen(int_ratio={r_o2:.6}, tem=tem, wave1=3729, wave2=3726)
ne_ar4 = Ar4.getTemDen(int_ratio={r_ar4:.6}, tem=tem, wave1=4711, wave2=4740)
print(f"T_e([O III]) = {{te_o3:.1f}} K | T_e([N II]) = {{te_n2:.1f}} K | n_e([O II]) = {{ne_o2:.1f}} cm^-3 | n_e([Ar IV]) = {{ne_ar4:.1f}} cm^-3")

# 4. Two-zone ionic abundances relative to H+ (de-reddened fluxes normalized to Hbeta = 100)
te_high = {te_high_expr}
te_low = {te_low_expr}
ab_O2p = O3.getIonAbundance(int_ratio={i_o3:.6e} * 100.0, tem=te_high, den=den, wave=5007)
ab_Op = O2.getIonAbundance(int_ratio={i_o2:.6e} * 100.0, tem=te_low, den=den, to_eval="L(3726)+L(3729)")
ab_Np = N2.getIonAbundance(int_ratio={i_n2:.6e} * 100.0, tem=te_low, den=den, wave=6584)
ab_Sp = S2.getIonAbundance(int_ratio={i_s2:.6e} * 100.0, tem=te_low, den=den, to_eval="L(6716)+L(6731)")

# 5. Total elemental abundances with Ionization Correction Factors (ICFs)
# Delgado-Inglada et al. (2014) / Peimbert & Costero (1969); S+-only scaling when [S III] is absent
flux_he2_4686_hb = {i_he2:.4}
he2p_over_h = 0.0805 * flux_he2_4686_hb
he2p_over_hep = float(np.clip(he2p_over_h / max(0.09 - he2p_over_h, 0.01), 0.0, 10.0))
icf_o = (1.0 + he2p_over_hep) ** (2.0 / 3.0)
o_h = (ab_Op + ab_O2p) * icf_o
icf_n = float(np.clip(o_h / ab_Op, 1.0, 50.0)) if ab_Op > 0 else 1.0
n_h = ab_Np * icf_n
icf_s = float(np.clip((o_h / ab_Op) ** 0.85, 1.0, 50.0)) if ab_Op > 0 else 1.0
s_h = ab_Sp * icf_s

def _fmt_log12(val):
    return f"{{12.0 + np.log10(val):.3f}}" if (np.isfinite(val) and val > 0) else "nan"

def _fmt_log10_ratio(num, denom):
    return f"{{np.log10(num / denom):.3f}}" if (np.isfinite(num) and np.isfinite(denom) and num > 0 and denom > 0) else "nan"

print(f"O+/H+  = {{ab_Op:.3e}} | 12+log10(O+/H+)  = {{_fmt_log12(ab_Op)}}")
print(f"O2+/H+ = {{ab_O2p:.3e}} | 12+log10(O2+/H+) = {{_fmt_log12(ab_O2p)}}")
print(f"N+/H+  = {{ab_Np:.3e}} | 12+log10(N+/H+)  = {{_fmt_log12(ab_Np)}}")
print(f"S+/H+  = {{ab_Sp:.3e}} | 12+log10(S+/H+)  = {{_fmt_log12(ab_Sp)}}")
print(f"ICF(O) = {{icf_o:.3f}} | ICF(N) = {{icf_n:.3f}} | ICF(S) = {{icf_s:.3f}}")
print(f"Total 12 + log10(O/H) = {{_fmt_log12(o_h)}}")
print(f"Total 12 + log10(N/H) = {{_fmt_log12(n_h)}} | log10(N/O) = {{_fmt_log10_ratio(n_h, o_h)}}")
print(f"Total 12 + log10(S/H) = {{_fmt_log12(s_h)}}")
"#,
        preset = preset,
        t_key = t_key,
        d_key = d_key,
        t_val = t_val,
        d_val_pyneb = d_val_pyneb,
        te_safe = te_safe,
        ne_safe = ne_safe,
        r_o3 = r_o3,
        r_n2 = r_n2,
        r_o2 = r_o2,
        r_ar4 = r_ar4,
        te_high_expr = te_high_expr,
        te_low_expr = te_low_expr,
        i_o3 = i_o3,
        i_o2 = i_o2,
        i_n2 = i_n2,
        i_s2 = i_s2,
        i_he2 = i_he2,
    )
}

/// Run the full PyNeb Nebular Diagnostics & Ionic Abundance Studio calculation.
pub fn run_pyneb_toolkit(req: &PynebToolkitRequest) -> PynebToolkitResponse {
    run_pyneb_toolkit_with_primary_override(req, None)
}

/// Run the full PyNeb Nebular Diagnostics & Ionic Abundance Studio calculation, optionally
/// overriding the primary `(T_e, n_e)` intersection (for example, from an external local PyNeb
/// `getCrossTemDen` solve) and recomputing all dependent two-zone temperatures, ionic/total
/// abundances, primary intersection row, and reproduction script consistently.
pub fn run_pyneb_toolkit_with_primary_override(
    req: &PynebToolkitRequest,
    primary_override: Option<(f64, f64)>,
) -> PynebToolkitResponse {
    let n_pts = req.grid_points.clamp(16, 64);
    let preset_clean = sanitize_preset_label(&req.preset);

    let r_o3 = sanitize_finite(req.ratio_o3_4363_5007, 1e-5, 1.0, default_r_o3());
    let r_n2 = sanitize_finite(req.ratio_n2_5755_6584, 1e-5, 1.0, default_r_n2());
    let r_s2 = sanitize_finite(req.ratio_s2_6716_6731, 0.1, 2.0, default_r_s2());
    let r_o2 = sanitize_finite(req.ratio_o2_3729_3726, 0.1, 2.0, default_r_o2());
    let r_ar4 = sanitize_finite(req.ratio_ar4_4711_4740, 0.05, 2.0, default_r_ar4());

    let flux_o3 = sanitize_finite(req.flux_o3_5007_hb, 1e-6, 1e4, default_i_o3_5007());
    let flux_o2 = sanitize_finite(req.flux_o2_3727_hb, 1e-6, 1e4, default_i_o2_3727());
    let flux_n2 = sanitize_finite(req.flux_n2_6584_hb, 1e-6, 1e4, default_i_n2_6584());
    let flux_s2 = sanitize_finite(req.flux_s2_6724_hb, 1e-6, 1e4, default_i_s2_6724());
    let flux_he2 = sanitize_finite(req.flux_he2_4686_hb, 0.0, 1e3, 0.0);

    let temp_specs: [(TempDiagnostic, f64); 2] = [
        (TempDiagnostic::Oiii4363_5007, r_o3),
        (TempDiagnostic::Nii5755_6584, r_n2),
    ];
    let den_specs: [(DensityDiagnostic, f64); 3] = [
        (DensityDiagnostic::Sii6716_6731, r_s2),
        (DensityDiagnostic::Oii3729_3726, r_o2),
        (DensityDiagnostic::Ariv4711_4740, r_ar4),
    ];

    // 1. Solve all pairwise (T_e, n_e) intersections.
    let mut intersections = Vec::with_capacity(6);
    let mut te_primary = 10_000.0;
    let mut ne_primary = 100.0;

    for (td, tr) in temp_specs {
        for (dd, dr) in den_specs {
            if let Some((te, ne, iters)) = solve_cross_tem_den(td, tr, dd, dr) {
                let is_primary = td == req.primary_temp_diag && dd == req.primary_density_diag;
                if is_primary {
                    te_primary = te;
                    ne_primary = ne;
                }
                intersections.push(CrossIntersection {
                    temp_diag: td.label().to_string(),
                    density_diag: dd.label().to_string(),
                    te_k: te,
                    ne_cm3: ne,
                    log_ne: ne.log10(),
                    iterations: iters,
                    is_primary,
                });
            }
        }
    }

    let mut applied_override = false;
    if let Some((ext_te, ext_ne)) = primary_override {
        if ext_te.is_finite() && ext_ne.is_finite() && ext_te > 0.0 && ext_ne > 0.0 {
            let te_clamped = ext_te.clamp(1_000.0, 100_000.0);
            let ne_clamped = ext_ne.clamp(1.0, 1.0e8);
            te_primary = te_clamped;
            ne_primary = ne_clamped;
            applied_override = true;
            if let Some(primary_row) = intersections.iter_mut().find(|row| row.is_primary) {
                primary_row.te_k = te_clamped;
                primary_row.ne_cm3 = ne_clamped;
                primary_row.log_ne = ne_clamped.log10();
            } else {
                intersections.push(CrossIntersection {
                    temp_diag: req.primary_temp_diag.label().to_string(),
                    density_diag: req.primary_density_diag.label().to_string(),
                    te_k: te_clamped,
                    ne_cm3: ne_clamped,
                    log_ne: ne_clamped.log10(),
                    iterations: 1,
                    is_primary: true,
                });
            }
        }
    }

    // Two-zone temperatures: T_e(high) from [O III], T_e(low) from [N II] or Garnett (1992).
    // When an external primary override is applied, pin the selected primary zone to te_primary
    // and evaluate the complementary zone at ne_primary so all abundances remain self-consistent.
    let (te_high, te_low) = if applied_override {
        match req.primary_temp_diag {
            TempDiagnostic::Oiii4363_5007 => {
                let high = te_primary;
                let low = solve_te_at_ne(TempDiagnostic::Nii5755_6584, r_n2, ne_primary)
                    .unwrap_or(0.7 * high + 3_000.0);
                (high, low)
            }
            TempDiagnostic::Nii5755_6584 => {
                let low = te_primary;
                let high = solve_te_at_ne(TempDiagnostic::Oiii4363_5007, r_o3, ne_primary)
                    .unwrap_or(te_primary);
                (high, low)
            }
        }
    } else {
        let high = solve_te_at_ne(TempDiagnostic::Oiii4363_5007, r_o3, ne_primary)
            .unwrap_or(te_primary);
        let low = solve_te_at_ne(TempDiagnostic::Nii5755_6584, r_n2, ne_primary)
            .unwrap_or(0.7 * high + 3_000.0);
        (high, low)
    };

    // 2. Build diagnostic locus curves across log10(n_e) in [1.0, 5.5] and T_e in [5000, 25000] K.
    let mut curves = Vec::with_capacity(5);
    let log_ne_min = 1.0_f64;
    let log_ne_step = (5.5_f64 - log_ne_min) / ((n_pts - 1) as f64);
    let te_min = 5_000.0_f64;
    let te_step = (25_000.0_f64 - te_min) / ((n_pts - 1) as f64);

    let ne_step = (LN_10 * log_ne_step).exp();
    let ne_start = (LN_10 * log_ne_min).exp();
    for (td, tr) in temp_specs {
        let mut lne_vec = Vec::with_capacity(n_pts);
        let mut te_vec = Vec::with_capacity(n_pts);
        let mut ne_cur = ne_start;
        for k in 0..n_pts {
            let lne = log_ne_min + (k as f64) * log_ne_step;
            if let Some(te) = solve_te_at_ne(td, tr, ne_cur) {
                lne_vec.push(lne);
                te_vec.push(te);
            }
            ne_cur *= ne_step;
        }
        curves.push(DiagnosticCurve {
            id: match td {
                TempDiagnostic::Oiii4363_5007 => "o3_4363_5007".to_string(),
                TempDiagnostic::Nii5755_6584 => "n2_5755_6584".to_string(),
            },
            label: td.label().to_string(),
            kind: "temperature".to_string(),
            observed_ratio: tr,
            log_ne: lne_vec,
            te_k: te_vec,
        });
    }

    for (dd, dr) in den_specs {
        let mut lne_vec = Vec::with_capacity(n_pts);
        let mut te_vec = Vec::with_capacity(n_pts);
        for k in 0..n_pts {
            let te = te_min + (k as f64) * te_step;
            if let Some(ne) = solve_ne_at_te(dd, dr, te) {
                lne_vec.push(ne.log10());
                te_vec.push(te);
            }
        }
        curves.push(DiagnosticCurve {
            id: match dd {
                DensityDiagnostic::Sii6716_6731 => "s2_6716_6731".to_string(),
                DensityDiagnostic::Oii3729_3726 => "o2_3729_3726".to_string(),
                DensityDiagnostic::Ariv4711_4740 => "ar4_4711_4740".to_string(),
            },
            label: dd.label().to_string(),
            kind: "density".to_string(),
            observed_ratio: dr,
            log_ne: lne_vec,
            te_k: te_vec,
        });
    }

    // 3. Ionic abundances: X^{i+}/H+ = (I_line / I_Hb) * (j_Hb / j_line).
    let j_hb_low = hbeta_emissivity(te_low, ne_primary);
    let j_hb_high = hbeta_emissivity(te_high, ne_primary);

    let o2_pops = ATOM_O2.level_populations(te_low, ne_primary);
    let j_o2_3727 = ATOM_O2.line_emissivity_from_pops(&o2_pops, 1, 0, ne_primary)
        + ATOM_O2.line_emissivity_from_pops(&o2_pops, 2, 0, ne_primary);
    let j_o3_5007 = ATOM_O3.line_emissivity(3, 2, te_high, ne_primary);
    let j_n2_6584 = ATOM_N2.line_emissivity(3, 2, te_low, ne_primary);
    let s2_pops = ATOM_S2.level_populations(te_low, ne_primary);
    let j_s2_6724 = ATOM_S2.line_emissivity_from_pops(&s2_pops, 2, 0, ne_primary)
        + ATOM_S2.line_emissivity_from_pops(&s2_pops, 1, 0, ne_primary);

    let o_plus = (flux_o2 * j_hb_low / j_o2_3727.max(1e-40)).max(1e-12);
    let o_2plus = (flux_o3 * j_hb_high / j_o3_5007.max(1e-40)).max(1e-12);
    let n_plus = (flux_n2 * j_hb_low / j_n2_6584.max(1e-40)).max(1e-12);
    let s_plus = (flux_s2 * j_hb_low / j_s2_6724.max(1e-40)).max(1e-12);

    let ionic_abundances = vec![
        IonicAbundanceRow {
            ion: "O+".to_string(),
            line_label: "[O II] 3726+3729".to_string(),
            flux_over_hb: flux_o2,
            te_used_k: te_low,
            ne_used_cm3: ne_primary,
            emissivity_ratio: j_o2_3727 / j_hb_low,
            abundance_x_over_h: o_plus,
            log12_x_over_h: 12.0 + o_plus.log10(),
        },
        IonicAbundanceRow {
            ion: "O2+".to_string(),
            line_label: "[O III] 5007".to_string(),
            flux_over_hb: flux_o3,
            te_used_k: te_high,
            ne_used_cm3: ne_primary,
            emissivity_ratio: j_o3_5007 / j_hb_high,
            abundance_x_over_h: o_2plus,
            log12_x_over_h: 12.0 + o_2plus.log10(),
        },
        IonicAbundanceRow {
            ion: "N+".to_string(),
            line_label: "[N II] 6584".to_string(),
            flux_over_hb: flux_n2,
            te_used_k: te_low,
            ne_used_cm3: ne_primary,
            emissivity_ratio: j_n2_6584 / j_hb_low,
            abundance_x_over_h: n_plus,
            log12_x_over_h: 12.0 + n_plus.log10(),
        },
        IonicAbundanceRow {
            ion: "S+".to_string(),
            line_label: "[S II] 6716+6731".to_string(),
            flux_over_hb: flux_s2,
            te_used_k: te_low,
            ne_used_cm3: ne_primary,
            emissivity_ratio: j_s2_6724 / j_hb_low,
            abundance_x_over_h: s_plus,
            log12_x_over_h: 12.0 + s_plus.log10(),
        },
    ];

    // 4. Ionization Correction Factors (Delgado-Inglada et al. 2014 / Peimbert & Costero 1969).
    // At T_e = 1e4 K (Case B), He++/H+ ~ 0.0805 * I(He II 4686)/I(Hb), and with He/H ~ 0.09:
    // He++/He+ = (He++/H+) / max(0.09 - He++/H+, 0.01); ICF(O) = (1 + He++/He+)^(2/3).
    let he2p_over_h = 0.0805 * flux_he2;
    let he2p_over_hep = (he2p_over_h / (0.09 - he2p_over_h).max(0.01)).clamp(0.0, 10.0);
    let icf_o_cbrt = (1.0 + he2p_over_hep).cbrt();
    let icf_o = icf_o_cbrt * icf_o_cbrt;
    let o_over_h = (o_plus + o_2plus) * icf_o;
    let log12_o_h = 12.0 + o_over_h.log10();

    // Peimbert & Costero (1969) ICF(N) = O / O+
    let icf_n = (o_over_h / o_plus).clamp(1.0, 50.0);
    let n_over_h = n_plus * icf_n;
    let log12_n_h = 12.0 + n_over_h.log10();
    let log_n_over_o = (n_over_h / o_over_h).log10();

    // S+-only ICF(S) scaling with (O/O+)^0.85 when [S III] (S2+) is not observed
    // (Stasinska 1978's [1 - (1 - O+/O)^3]^(-1/3) applies only to S+ + S2+, not S+ alone).
    let icf_s = (o_over_h / o_plus).powf(0.85).clamp(1.0, 50.0);
    let s_over_h = s_plus * icf_s;
    let log12_s_h = 12.0 + s_over_h.log10();

    // Asplund et al. (2009) solar 12 + log10(O/H) = 8.69
    let z_over_z_solar = 10.0_f64.powf(log12_o_h - 8.69);

    let total_abundances = TotalAbundanceSummary {
        o_plus_over_h: o_plus,
        o_2plus_over_h: o_2plus,
        n_plus_over_h: n_plus,
        s_plus_over_h: s_plus,
        icf_o,
        icf_n,
        icf_s,
        o_over_h,
        log12_o_h,
        n_over_h,
        log12_n_h,
        log_n_over_o,
        s_over_h,
        log12_s_h,
        z_over_z_solar,
    };

    let run_pyneb_py = generate_run_pyneb_script(req, te_primary, ne_primary);

    PynebToolkitResponse {
        preset: preset_clean,
        engine_used: "native_rust".to_string(),
        external_engine_note: None,
        upstream_version: None,
        te_primary_k: te_primary,
        ne_primary_cm3: ne_primary,
        log_ne_primary: ne_primary.log10(),
        te_high_k: te_high,
        te_low_k: te_low,
        intersections,
        curves,
        ionic_abundances,
        total_abundances,
        run_pyneb_py,
        bibtex: PYNEB_BIBTEX.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn five_level_populations_sum_to_unity_and_stay_positive() {
        for atom in [atom_o3(), atom_n2(), atom_s2(), atom_o2(), atom_ar4()] {
            let pops = atom.level_populations(10_000.0, 1_000.0);
            let sum: f64 = pops.iter().sum();
            assert!((sum - 1.0).abs() < 1e-10, "{} sum = {}", atom.name, sum);
            assert!(pops.iter().all(|&p| (0.0..=1.0).contains(&p)));
        }
    }

    #[test]
    fn density_diagnostics_match_physical_limits() {
        let r_s2_low = ratio_s2_6716_6731(10_000.0, 1.0);
        let r_s2_high = ratio_s2_6716_6731(10_000.0, 1.0e6);
        assert!(r_s2_low > 1.35 && r_s2_low < 1.55, "S II low={r_s2_low}");
        assert!(r_s2_high > 0.38 && r_s2_high < 0.50, "S II high={r_s2_high}");

        let r_o2_low = ratio_o2_3729_3726(10_000.0, 1.0);
        let r_o2_high = ratio_o2_3729_3726(10_000.0, 1.0e6);
        assert!(r_o2_low > 1.40 && r_o2_low < 1.60, "O II low={r_o2_low}");
        assert!(r_o2_high > 0.25 && r_o2_high < 0.42, "O II high={r_o2_high}");

        let r_ar4_low = ratio_ar4_4711_4740(10_000.0, 1.0);
        let r_ar4_high = ratio_ar4_4711_4740(10_000.0, 1.0e7);
        assert!(r_ar4_low > 1.25 && r_ar4_low < 1.55, "Ar IV low={r_ar4_low}");
        assert!(r_ar4_high > 0.08 && r_ar4_high < 0.22, "Ar IV high={r_ar4_high}");
    }

    #[test]
    fn cross_tem_den_recovers_ground_truth_te_ne() {
        let true_te = 12_500.0;
        let true_ne = 850.0;
        let r_o3 = ratio_o3_4363_5007(true_te, true_ne);
        let r_s2 = ratio_s2_6716_6731(true_te, true_ne);

        let (rec_te, rec_ne, _iters) = solve_cross_tem_den(
            TempDiagnostic::Oiii4363_5007,
            r_o3,
            DensityDiagnostic::Sii6716_6731,
            r_s2,
        )
        .expect("cross intersection should converge");

        assert!(
            (rec_te - true_te).abs() < 5.0,
            "recovered Te={rec_te}, expected {true_te}"
        );
        assert!(
            (rec_ne - true_ne).abs() / true_ne < 0.01,
            "recovered ne={rec_ne}, expected {true_ne}"
        );
    }

    #[test]
    fn toolkit_presets_produce_physical_metallicities_and_pyneb_script() {
        let orion = run_pyneb_toolkit(&PynebToolkitRequest::preset("orion"));
        let izw18 = run_pyneb_toolkit(&PynebToolkitRequest::preset("izw18"));

        assert!(orion.te_primary_k > 7_000.0 && orion.te_primary_k < 11_000.0);
        assert!(izw18.te_primary_k > 15_000.0 && izw18.te_primary_k < 25_000.0);
        assert!(
            orion.total_abundances.log12_o_h > izw18.total_abundances.log12_o_h + 0.5,
            "Orion ({}) should be more metal-rich than I Zw 18 ({})",
            orion.total_abundances.log12_o_h,
            izw18.total_abundances.log12_o_h
        );
        assert_eq!(orion.curves.len(), 5);
        assert_eq!(orion.intersections.len(), 6);
        assert_eq!(orion.ionic_abundances.len(), 4);
        assert!(orion.run_pyneb_py.contains("pn.Atom"));
        assert!(orion.run_pyneb_py.contains("getCrossTemDen"));
        assert!(orion.bibtex.contains("Luridiana2015A&A...573A..42L"));
        assert_eq!(orion.engine_used, "native_rust");
    }

    #[test]
    fn non_finite_and_extreme_inputs_produce_finite_bounded_outputs() {
        let mut bad = PynebToolkitRequest::preset("orion");
        bad.preset = "bad\"; import os #".to_string();
        bad.ratio_o3_4363_5007 = f64::NAN;
        bad.ratio_n2_5755_6584 = f64::INFINITY;
        bad.ratio_s2_6716_6731 = -5.0;
        bad.flux_o3_5007_hb = f64::INFINITY;
        bad.flux_o2_3727_hb = f64::NEG_INFINITY;
        bad.flux_n2_6584_hb = f64::NAN;
        bad.flux_s2_6724_hb = 0.0;
        bad.flux_he2_4686_hb = f64::INFINITY;
        bad.grid_points = 9999;

        let res = run_pyneb_toolkit(&bad);
        assert!(res.te_primary_k.is_finite());
        assert!(res.ne_primary_cm3.is_finite());
        assert!(res.log_ne_primary.is_finite());
        assert!(res.total_abundances.log12_o_h.is_finite());
        assert!(res.total_abundances.log_n_over_o.is_finite());
        assert!(res.total_abundances.z_over_z_solar.is_finite());
        assert!(res.curves.iter().all(|c| c.log_ne.len() <= 64));
        assert!(!res.preset.contains('"'));
        assert!(!res.preset.contains(';'));
    }

    #[test]
    fn exported_script_uses_o3_temp_for_o2p_and_applies_all_icfs() {
        let mut req = PynebToolkitRequest::preset("ngc7027");
        req.primary_temp_diag = TempDiagnostic::Nii5755_6584;
        req.flux_he2_4686_hb = 0.42;

        let res = run_pyneb_toolkit(&req);
        let script = &res.run_pyneb_py;

        assert!(script.contains("te_o3 = O3.getTemDen("));
        assert!(script.contains("te_high = te_o3 if np.isfinite(te_o3) else tem"));
        assert!(script.contains("O3.getIonAbundance(") && script.contains("tem=te_high"));
        assert!(!script.contains("pn.ICF()"));
        assert!(!script.contains("atom_abun"));
        assert!(script.contains("flux_he2_4686_hb = 0.4200"));
        assert!(script.contains("he2p_over_h = 0.0805 * flux_he2_4686_hb"));
        assert!(script.contains("icf_o = (1.0 + he2p_over_hep) ** (2.0 / 3.0)"));
        assert!(script.contains("icf_s = "));
        assert!(script.contains("Total 12 + log10(S/H)"));
    }

    #[test]
    fn primary_override_recomputes_all_dependent_outputs_consistently() {
        let mut req = PynebToolkitRequest::preset("orion");
        req.primary_temp_diag = TempDiagnostic::Oiii4363_5007;
        let native = run_pyneb_toolkit(&req);
        let ext_te = 11_250.0;
        let ext_ne = 2_400.0;
        let overridden = run_pyneb_toolkit_with_primary_override(&req, Some((ext_te, ext_ne)));

        assert!((overridden.te_primary_k - ext_te).abs() < 1e-9);
        assert!((overridden.ne_primary_cm3 - ext_ne).abs() < 1e-9);
        assert!((overridden.log_ne_primary - ext_ne.log10()).abs() < 1e-9);
        assert!((overridden.te_high_k - ext_te).abs() < 1e-9);

        let primary_row = overridden
            .intersections
            .iter()
            .find(|r| r.is_primary)
            .expect("primary intersection row");
        assert!((primary_row.te_k - ext_te).abs() < 1e-9);
        assert!((primary_row.ne_cm3 - ext_ne).abs() < 1e-9);
        assert!((primary_row.log_ne - ext_ne.log10()).abs() < 1e-9);

        for row in &overridden.ionic_abundances {
            assert!((row.ne_used_cm3 - ext_ne).abs() < 1e-9);
            if row.ion == "O2+" {
                assert!((row.te_used_k - overridden.te_high_k).abs() < 1e-9);
            } else {
                assert!((row.te_used_k - overridden.te_low_k).abs() < 1e-9);
            }
        }
        assert!(
            (overridden.total_abundances.log12_o_h - native.total_abundances.log12_o_h).abs()
                > 1e-3,
            "Overridden abundances should reflect external (Te, ne)"
        );
        assert!(overridden.run_pyneb_py.contains("11250.0 K"));
        assert!(overridden.run_pyneb_py.contains("2400.0 cm^-3"));
    }

    #[test]
    fn s_plus_only_icf_scales_with_o_over_o_plus_and_matches_exported_script() {
        // High-excitation PN (NGC 7027) and low-metallicity H II region (I Zw 18) have O+/O << 1,
        // where S2+ dominates sulfur and Stasinska (1978)'s (S+ + S2+) ICF would underestimate S/H.
        for preset in ["orion", "ngc7027", "izw18"] {
            let res = run_pyneb_toolkit(&PynebToolkitRequest::preset(preset));
            let ta = &res.total_abundances;
            let expected_icf_s = (ta.o_over_h / ta.o_plus_over_h).powf(0.85).clamp(1.0, 50.0);
            assert!(
                (ta.icf_s - expected_icf_s).abs() < 1e-12,
                "{preset}: icf_s={} vs expected {expected_icf_s}",
                ta.icf_s
            );
            assert!(
                (ta.s_over_h - ta.s_plus_over_h * ta.icf_s).abs() / ta.s_over_h < 1e-12,
                "{preset}: s_over_h inconsistent with s_plus * icf_s"
            );
            assert!(
                res.run_pyneb_py.contains("(o_h / ab_Op) ** 0.85"),
                "{preset}: exported run_pyneb.py must use S+-only ICF scaling"
            );
        }
        // In high-excitation I Zw 18 (O+/O << 1), S+-only ICF(S) must exceed the old
        // Stasinska (1978) (S+ + S2+) factor by >2x.
        let izw18 = run_pyneb_toolkit(&PynebToolkitRequest::preset("izw18"));
        let o_frac = (izw18.total_abundances.o_plus_over_h / izw18.total_abundances.o_over_h)
            .clamp(0.01, 0.99);
        let old_stasinska_s12 = (1.0 - (1.0 - o_frac).powi(3)).powf(-1.0 / 3.0);
        assert!(
            izw18.total_abundances.icf_s > 2.0 * old_stasinska_s12,
            "I Zw 18 S+-only ICF(S) ({:.3}) should exceed (S+ + S2+) ICF ({:.3}) by >2x",
            izw18.total_abundances.icf_s,
            old_stasinska_s12
        );
    }

    #[test]
    fn icf_o_uses_he2_over_he_plus_ratio_in_rust_and_python_script() {
        // NGC 7027 has strong He II 4686/Hbeta ~ 0.42:
        // He++/H+ ~ 0.0805 * 0.42 = 0.03381; He++/He+ = 0.03381 / (0.09 - 0.03381) ~ 0.602;
        // ICF(O) = (1 + He++/He+)^(2/3) ~ 1.37 (Delgado-Inglada+14 / Kingsburgh & Barlow 1994).
        let ngc7027 = run_pyneb_toolkit(&PynebToolkitRequest::preset("ngc7027"));
        assert!(
            ngc7027.total_abundances.icf_o > 1.25 && ngc7027.total_abundances.icf_o < 1.55,
            "NGC 7027 ICF(O) should be ~1.37 (using He++/He+, not He++/H+), got {:.4}",
            ngc7027.total_abundances.icf_o
        );
        assert!(
            ngc7027.run_pyneb_py.contains("he2p_over_h = 0.0805 * flux_he2_4686_hb")
                && ngc7027.run_pyneb_py.contains("he2p_over_hep ="),
            "Exported run_pyneb.py must compute He++/He+ for ICF(O)"
        );

        // Orion H II region has negligible He II 4686 -> ICF(O) == 1.0
        let orion = run_pyneb_toolkit(&PynebToolkitRequest::preset("orion"));
        assert!(
            (orion.total_abundances.icf_o - 1.0).abs() < 1.0e-6,
            "Orion H II region (no He II 4686) must have ICF(O) ~ 1.0, got {:.6}",
            orion.total_abundances.icf_o
        );
    }

    #[test]
    fn wave96c_batch34_pyneb_golden_parity() {
        // Verify single-solve line_ratio and AtomTempCache match direct double line_emissivity within <= 1e-12
        for (te, ne) in [(7_500.0, 50.0), (10_000.0, 1_000.0), (18_000.0, 3.5e4)] {
            let checks = [
                ("O III", ratio_o3_4363_5007(te, ne), atom_o3().line_emissivity(4, 3, te, ne) / atom_o3().line_emissivity(3, 2, te, ne)),
                ("N II", ratio_n2_5755_6584(te, ne), atom_n2().line_emissivity(4, 3, te, ne) / atom_n2().line_emissivity(3, 2, te, ne)),
                ("S II", ratio_s2_6716_6731(te, ne), atom_s2().line_emissivity(2, 0, te, ne) / atom_s2().line_emissivity(1, 0, te, ne)),
                ("O II", ratio_o2_3729_3726(te, ne), atom_o2().line_emissivity(1, 0, te, ne) / atom_o2().line_emissivity(2, 0, te, ne)),
                ("Ar IV", ratio_ar4_4711_4740(te, ne), atom_ar4().line_emissivity(2, 0, te, ne) / atom_ar4().line_emissivity(1, 0, te, ne)),
            ];
            for (name, got, expected) in checks {
                let rel = (got - expected).abs() / expected.abs().max(1e-30);
                assert!(
                    rel <= 1.0e-12,
                    "{name} ratio parity mismatch at (Te={te}, ne={ne}): got={got:.15e}, exp={expected:.15e}, rel={rel:.3e}"
                );
            }
            // Verify AtomTempCache matches direct FiveLevelAtom::level_populations
            for (atom, u1, l1, u2, l2) in [
                (&ATOM_S2, 2, 0, 1, 0),
                (&ATOM_O2, 1, 0, 2, 0),
                (&ATOM_AR4, 2, 0, 1, 0),
            ] {
                let cache = AtomTempCache::new(atom, te);
                let got_r = cache.line_ratio(u1, l1, u2, l2, ne);
                let exp_r = atom.line_ratio(u1, l1, u2, l2, te, ne);
                let rel = (got_r - exp_r).abs() / exp_r.abs().max(1e-30);
                assert!(rel <= 1.0e-12, "AtomTempCache mismatch for {}: rel={rel:.3e}", atom.name);
            }
        }

        // Verify cbrt-squared ICF(O) parity against powf(2/3)
        let ngc7027 = run_pyneb_toolkit(&PynebToolkitRequest::preset("ngc7027"));
        let he2p_over_h: f64 = 0.0805 * 0.42;
        let he2p_over_hep = (he2p_over_h / (0.09 - he2p_over_h).max(0.01)).clamp(0.0, 10.0);
        let exp_icf_o = (1.0 + he2p_over_hep).powf(2.0 / 3.0);
        assert!(
            (ngc7027.total_abundances.icf_o - exp_icf_o).abs() / exp_icf_o <= 1.0e-12,
            "ICF(O) parity mismatch"
        );
    }

    #[test]
    fn wave108g_batch65_pyneb_golden_parity() {
        let rel = |a: f64, b: f64| (a - b).abs() / b.abs().max(1.0e-30);

        // 1. Direct 4-exp equilibrium assembly + AtomTempCache (mat_rad + ne * mat_coll)
        //    parity against unoptimized 10-exp rate-matrix reference
        let ref_pops = |atom: &FiveLevelAtom, te_k: f64, ne_cm3: f64| -> [f64; 5] {
            let te = te_k.clamp(1_000.0, 100_000.0);
            let ne = ne_cm3.clamp(1.0e-2, 1.0e9);
            let coll_scale = COLL_PREFACTOR * (te * 1.0e-4).powf(atom.omega_alpha) / te.sqrt();
            let mut rate = [[0.0_f64; 5]; 5];
            for i in 0..5 {
                for j in (i + 1)..5 {
                    let q_ji = coll_scale * atom.omega_10k[i][j] / atom.g[j];
                    let de = (atom.energy_cm1[j] - atom.energy_cm1[i]).max(0.0);
                    let q_ij = (atom.g[j] / atom.g[i]) * q_ji * (-de / (KB_CM1_PER_K * te)).exp();
                    rate[i][j] = ne * q_ij;
                    rate[j][i] = atom.a_ji[j][i] + ne * q_ji;
                }
            }
            let mut mat = [[0.0_f64; 5]; 5];
            for (row, mat_row) in mat.iter_mut().enumerate().take(4) {
                let lvl = row + 1;
                let mut loss = 0.0;
                for (other, rate_from) in rate.iter().enumerate() {
                    if other != lvl {
                        mat_row[other] = rate_from[lvl];
                        loss += rate[lvl][other];
                    }
                }
                mat_row[lvl] = -loss;
            }
            mat[4] = [1.0; 5];
            normalize_populations(solve_5x5(mat, [0.0, 0.0, 0.0, 0.0, 1.0]))
        };

        for atom in [&ATOM_O3, &ATOM_N2, &ATOM_S2, &ATOM_O2, &ATOM_AR4] {
            for &(te, ne) in &[(5_500.0, 25.0), (11_500.0, 800.0), (22_000.0, 6.0e4)] {
                let expected = ref_pops(atom, te, ne);
                let got_direct = atom.level_populations(te, ne);
                let got_cached = AtomTempCache::new(atom, te).level_populations(ne);
                for lvl in 0..5 {
                    assert!(
                        rel(got_direct[lvl], expected[lvl]) <= 1.0e-12,
                        "direct pops mismatch for {} lvl={lvl} at (Te={te}, ne={ne})",
                        atom.name
                    );
                    assert!(
                        rel(got_cached[lvl], expected[lvl]) <= 1.0e-12,
                        "cached pops mismatch for {} lvl={lvl} at (Te={te}, ne={ne})",
                        atom.name
                    );
                }
            }
        }

        // 2. Geometric-bisection solve_ne_at_te & hoisted solve_te_at_ne roundtrip parity
        for diag in [
            DensityDiagnostic::Sii6716_6731,
            DensityDiagnostic::Oii3729_3726,
            DensityDiagnostic::Ariv4711_4740,
        ] {
            let te = 11_000.0;
            let ne_true = 1_250.0;
            let target = diag.evaluate(te, ne_true);
            let ne_solved = solve_ne_at_te(diag, target, te).expect("ne solution");
            assert!(
                rel(ne_solved, ne_true) <= 1.0e-12,
                "solve_ne_at_te roundtrip mismatch for {:?}: got={ne_solved} ref={ne_true}",
                diag
            );
        }
        for diag in [TempDiagnostic::Oiii4363_5007, TempDiagnostic::Nii5755_6584] {
            let te_true = 13_400.0;
            let ne = 500.0;
            let target = diag.evaluate(te_true, ne);
            let te_solved = solve_te_at_ne(diag, target, ne).expect("te solution");
            assert!(
                rel(te_solved, te_true) <= 1.0e-12,
                "solve_te_at_ne roundtrip mismatch for {:?}: got={te_solved} ref={te_true}",
                diag
            );
        }
    }

    #[test]
    fn partial_json_preset_deserialization_uses_preset_defaults_and_preserves_overrides() {
        let izw18_partial: PynebToolkitRequest =
            serde_json::from_str(r#"{"preset": "izw18"}"#).expect("izw18 partial JSON");
        assert_eq!(izw18_partial.preset, "izw18");
        assert!((izw18_partial.ratio_o3_4363_5007 - 0.0285).abs() < 1e-12);
        assert!((izw18_partial.flux_n2_6584_hb - 0.012).abs() < 1e-12);
        let res = run_pyneb_toolkit(&izw18_partial);
        assert!(
            res.te_primary_k > 15_000.0,
            "I Zw 18 partial preset must yield hot Te > 15,000 K, got {}",
            res.te_primary_k
        );
        assert!(
            res.total_abundances.log12_o_h < 7.6,
            "I Zw 18 partial preset must yield low metallicity < 7.6, got {}",
            res.total_abundances.log12_o_h
        );

        // Partial preset with explicit field override preserves NGC 7027 base + override
        let ngc_override: PynebToolkitRequest =
            serde_json::from_str(r#"{"preset": "ngc7027", "ratio_o3_4363_5007": 0.021}"#)
                .expect("ngc7027 partial override JSON");
        assert_eq!(ngc_override.preset, "ngc7027");
        assert_eq!(ngc_override.primary_density_diag, DensityDiagnostic::Ariv4711_4740);
        assert!((ngc_override.flux_he2_4686_hb - 0.42).abs() < 1e-12);
        assert!((ngc_override.ratio_o3_4363_5007 - 0.021).abs() < 1e-12);

        // Unknown preset string is preserved so server validation can reject it with HTTP 400
        let unknown: PynebToolkitRequest =
            serde_json::from_str(r#"{"preset": "bogus_nebula"}"#).expect("unknown preset JSON");
        assert_eq!(unknown.preset, "bogus_nebula");
        assert!(!PynebToolkitRequest::is_known_preset(&unknown.preset));
        for valid in PYNEB_KNOWN_PRESETS {
            assert!(PynebToolkitRequest::is_known_preset(valid));
        }
    }

    #[test]
    fn generate_run_pyneb_script_preserves_tiny_fluxes_and_guards_log10() {
        let mut req = PynebToolkitRequest::preset("izw18");
        req.flux_n2_6584_hb = 0.0;
        req.flux_s2_6724_hb = 1.0e-5;
        let script = generate_run_pyneb_script(&req, 19_000.0, 100.0);
        assert!(
            !script.contains("int_ratio=0.0000"),
            "zero/tiny fluxes must not be truncated to 0.0000 in run_pyneb.py"
        );
        assert!(
            script.contains("int_ratio=1.000000e-6 * 100.0"),
            "clamped zero flux should be formatted in scientific notation"
        );
        assert!(
            script.contains("int_ratio=1.000000e-5 * 100.0"),
            "tiny flux 1e-5 should be formatted in scientific notation"
        );
        assert!(
            script.contains("def _fmt_log12(val):"),
            "generated script must guard np.log10 against non-positive values"
        );
        assert!(
            script.contains("def _fmt_log10_ratio(num, denom):"),
            "generated script must guard log10(n_h / o_h) against non-positive values"
        );
    }

    #[test]
    fn pyneb_request_accepts_prefer_upstream_and_standard_engine_mode_aliases() {
        let by_prefer: PynebToolkitRequest =
            serde_json::from_str(r#"{"prefer_upstream": true}"#).unwrap();
        assert_eq!(by_prefer.engine_mode, PynebEngineMode::ExternalPyneb);

        let by_upstream: PynebToolkitRequest =
            serde_json::from_str(r#"{"prefer_upstream": true, "engine_mode": "upstream"}"#)
                .unwrap();
        assert_eq!(by_upstream.engine_mode, PynebEngineMode::ExternalPyneb);

        let by_auto_prefer: PynebToolkitRequest =
            serde_json::from_str(r#"{"engine_mode": "auto", "prefer_upstream": true}"#).unwrap();
        assert_eq!(by_auto_prefer.engine_mode, PynebEngineMode::ExternalPyneb);

        let by_preview: PynebToolkitRequest =
            serde_json::from_str(r#"{"engine_mode": "preview", "prefer_upstream": true}"#).unwrap();
        assert_eq!(by_preview.engine_mode, PynebEngineMode::NativeRust);

        assert!(serde_json::from_str::<PynebToolkitRequest>(r#"{"engine_mode": "bogus"}"#).is_err());
    }
}
