//! The HaloSight line list (`halosight-v1`): one cited set of absorption lines.
//!
//! Trident 1.4.2 and temet 0.9.3 share 68 lines and differ on 32 of them (f by more than 5%
//! or gamma by more than 20%), so neither is adopted. Every wavelength, oscillator strength, damping
//! constant and lower-level energy here is copied from one row of a published table, named
//! per line in [`LineSpec::source`] and [`LineSpec::source_ref`] (a multiplet mean takes the
//! Gamma its components share, and three O I blends the A of their multiplet):
//!
//! 1. Morton (2003, ApJS 149, 205), Table 2, for lines longward of the Lyman limit. It is
//!    the critical compilation the quasar absorption-line literature uses, and it lists the
//!    total damping constant of the upper level. Single-isotope sections are skipped, except
//!    Ar I, which Morton gives only for 40Ar. A Gamma below the line's own A is not used.
//! 2. Verner, Verner & Ferland (1996, ADNDT 64, 1), Table 1, for everything else it lists
//!    (the EUV and X-ray lines Morton does not cover, and Ca II: the machine-readable
//!    Table 2 has no calcium section).
//! 3. NIST Atomic Spectra Database 5.12 for lines in neither table (H I Lyman 32 to 40,
//!    O I 922.008) and for Fe XVII 15.015, where the engine already prefers NIST's
//!    evaluated f = 2.31 to Verner's theoretical 2.95 (`docs/VALIDATION_THOR_SALSA.md`).
//!
//! The list holds every line of Trident 1.4.2 `lines.txt` and of temet 0.9.3
//! `spectra/util.py`, the 16 engine lines of [`crate::ionization::ION_SPECS`], Mg X 609
//! and Ne IX 13.447. Trident and temet only decide which lines are included. The table is
//! built by `scripts/build_line_catalog.py`; `tests/line_catalog.rs` compares every line
//! with both lists and pins each disagreement with its size.
//!
//! What a caller must respect:
//!
//! - [`GammaKind::SingleBranch`]: the source gives only this line's transition probability.
//!   It is a lower limit to the damping constant, which matters for damped lines only.
//! - [`LineSpec::e_lower_cm1`] above zero: the line absorbs from an excited level. An
//!   ion-fraction table gives no level populations, so the ion density is not the absorber
//!   density for such a line.
//! - [`LineSpec::multiplet`]: an unresolved multiplet mean (the H I Lyman series, and the
//!   combined entries temet and the engine use). Its components may also be listed; never
//!   add a multiplet row to its own components.
//! - Ids cut the wavelength, they do not round it (`OVI_1031`, `HI_1025`). Lines of one
//!   ion that share the integer all carry the fewest decimals that separate them
//!   (`OVII_17.3`, `OVII_17.7`). Ids are stable within `halosight-v1` only.

use serde::Serialize;
use std::sync::OnceLock;

/// Name of this line list, for API requests and provenance labels.
pub const LINE_LIST_ID: &str = "halosight-v1";

const TSV: &str = include_str!("../data/lines_halosight_v1.tsv");
const HEADER: &str = "id\telement\tstage\tlambda_vac_A\tf\tgamma_s\tgamma_kind\te_lower_cm1\tkind\tmass_amu\tsource\tsource_ref";

/// The table a line's atomic data were copied from.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize)]
pub enum LineSource {
    Morton2003,
    Verner1996,
    #[serde(rename = "NIST_ASD")]
    NistAsd,
}

impl LineSource {
    /// Full reference, for export headers and the UI.
    pub fn citation(self) -> &'static str {
        match self {
            Self::Morton2003 => "Morton 2003, ApJS 149, 205, Table 2",
            Self::Verner1996 => "Verner, Verner & Ferland 1996, ADNDT 64, 1, Table 1",
            Self::NistAsd => "Kramida et al., NIST Atomic Spectra Database 5.12",
        }
    }
}

/// What [`LineSpec::gamma_s`] is.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize)]
pub enum GammaKind {
    /// Damping constant of the upper level (sum over all its decays).
    #[serde(rename = "total")]
    Total,
    /// Transition probability of this line only: a lower limit to the damping constant.
    #[serde(rename = "A_ki")]
    SingleBranch,
}

/// One absorption line of the list.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct LineSpec {
    /// `OVI_1031`: ion, underscore, vacuum wavelength cut to the digits that make it unique.
    pub id: &'static str,
    /// Element symbol (`Mg`).
    pub element: &'static str,
    /// Spectroscopic ion stage: 1 is the neutral atom, so O VI is 6 (charge = stage - 1).
    pub stage: u8,
    /// Vacuum rest wavelength [Angstrom].
    pub lambda_a: f64,
    /// Absorption oscillator strength.
    pub f_osc: f64,
    /// Radiative damping constant [s^-1]; see [`GammaKind`].
    pub gamma_s: f64,
    pub gamma_kind: GammaKind,
    /// Energy of the lower level [cm^-1]; zero for the ground level.
    pub e_lower_cm1: f64,
    /// True for an unresolved multiplet mean.
    pub multiplet: bool,
    /// Atomic mass [amu], the value `ION_SPECS` uses for the same element.
    pub mass_amu: f64,
    pub source: LineSource,
    /// File and row the values were copied from (`morton03_table2.dat:1474`).
    pub source_ref: &'static str,
}

impl LineSpec {
    /// Ion name in the engine's spelling (`OVI`, `FeXVII`), as in `IonSpec::name`.
    pub fn ion(&self) -> &'static str {
        self.id.split('_').next().unwrap_or(self.id)
    }

    /// False when the line absorbs from an excited level.
    pub fn from_ground_level(&self) -> bool {
        self.e_lower_cm1 == 0.0
    }
}

fn parse(tsv: &'static str) -> Result<Vec<LineSpec>, String> {
    let mut rows = tsv.lines().filter(|l| !l.starts_with('#') && !l.is_empty());
    if rows.next() != Some(HEADER) {
        return Err("line list: unexpected column header".into());
    }
    let mut lines = Vec::new();
    for row in rows {
        let c: Vec<&'static str> = row.split('\t').collect();
        if c.len() != 12 {
            return Err(format!("line list: {} columns in `{row}`", c.len()));
        }
        let num = |i: usize| -> Result<f64, String> {
            match c[i].parse::<f64>() {
                Ok(v) if v.is_finite() && v >= 0.0 => Ok(v),
                _ => Err(format!("line list: bad number `{}` in `{row}`", c[i])),
            }
        };
        lines.push(LineSpec {
            id: c[0],
            element: c[1],
            stage: c[2]
                .parse()
                .map_err(|_| format!("line list: bad stage in `{row}`"))?,
            lambda_a: num(3)?,
            f_osc: num(4)?,
            gamma_s: num(5)?,
            gamma_kind: match c[6] {
                "total" => GammaKind::Total,
                "A_ki" => GammaKind::SingleBranch,
                other => return Err(format!("line list: gamma kind `{other}`")),
            },
            e_lower_cm1: num(7)?,
            multiplet: match c[8] {
                "line" => false,
                "multiplet" => true,
                other => return Err(format!("line list: kind `{other}`")),
            },
            mass_amu: num(9)?,
            source: match c[10] {
                "Morton2003" => LineSource::Morton2003,
                "Verner1996" => LineSource::Verner1996,
                "NIST_ASD" => LineSource::NistAsd,
                other => return Err(format!("line list: source `{other}`")),
            },
            source_ref: c[11],
        });
    }
    Ok(lines)
}

/// Every line of `halosight-v1`, ordered by atomic number, ion stage and wavelength.
pub fn line_catalog() -> &'static [LineSpec] {
    static LINES: OnceLock<Vec<LineSpec>> = OnceLock::new();
    LINES.get_or_init(|| parse(TSV).expect("embedded line list"))
}

/// Look a line up by id (`OVI_1037`).
pub fn find_line(id: &str) -> Option<&'static LineSpec> {
    line_catalog().iter().find(|l| l.id == id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn embedded_list_parses_and_ids_resolve() {
        let lines = line_catalog();
        assert!(lines.len() >= 300);
        let o6 = find_line("OVI_1037").expect("O VI 1037");
        assert_eq!((o6.element, o6.stage, o6.ion()), ("O", 6, "OVI"));
        assert_eq!(o6.source, LineSource::Morton2003);
        assert!(find_line("OVI_1038").is_none());
    }

    #[test]
    fn malformed_tables_are_rejected() {
        let row = "XI_1\tX\t1\t1.0\t0.5\t1e8\ttotal\t0\tline\t1.0\tMorton2003\tx:1";
        let table = |r: &str| -> &'static str {
            Box::leak(format!("# c\n{HEADER}\n{r}\n").into_boxed_str())
        };
        assert_eq!(parse(table(row)).unwrap().len(), 1);
        assert!(
            parse(Box::leak(format!("{row}\n").into_boxed_str())).is_err(),
            "missing header"
        );
        assert!(
            parse(table(&row.replace("0.5", "-0.5"))).is_err(),
            "negative f"
        );
        assert!(
            parse(table(&row.replace("1e8", "nan"))).is_err(),
            "NaN gamma"
        );
        assert!(
            parse(table(&row.replace("total", "Total"))).is_err(),
            "unknown gamma kind"
        );
        assert!(
            parse(table(&row.replace("Morton2003", "memory"))).is_err(),
            "unknown source"
        );
        assert!(
            parse(table(&row.replace("\tx:1", ""))).is_err(),
            "missing column"
        );
    }
}
