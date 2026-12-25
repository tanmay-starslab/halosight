//! Every ionisation stage of the CLOUDY c23.01 / FG20 grid, keyed by element and stage.
//!
//! Every stage of the 30 elements CLOUDY solves, H to Zn: 495 stages plus H2. The 16-ion table
//! and the O II, O III, N II, H II rows of [`IonizationModel::Cloudy23Fg20`] are 20 of these 496
//! rows. The grid was run again with the same deck to keep all 30 elements; the rows the tables
//! share are byte-identical (`tests/stage_table.rs`).
//!
//! - Same axes and u8 encoding as the 16-ion tables (`cloudy_stages_c23_fg20_meta.json`).
//! - Same interpolation: the 16-ion reader's own code evaluates a row here, so a shared row
//!   returns the same bits as [`crate::ionization::log10_ion_fraction_with_model`].
//! - The row layout is read from the meta JSON, so a table with more elements needs no code
//!   change (`scripts/cloudy_c23_fg20_grid.py pack-stages`).
//! - The table is embedded gzipped (4.6 MB) and decompressed on first use; its 50.8 MB then stay
//!   in memory for the life of the process.
//!
//! What a caller must respect:
//!
//! - Stages are spectroscopic: 1 is the neutral atom, so O VI is `("O", 6)`. This is the
//!   numbering of `LineSpec::stage` in the line list.
//! - `("H2", 1)` is CLOUDY's third hydrogen column, the fraction of hydrogen nuclei in H2
//!   (H I + H II + H2 sums to 1). It is not an ion stage and is never `("H", 3)`.
//! - H I absorption follows the engine's own H I rule (the snapshot's neutral fraction), not
//!   `("H", 1)` of this table.
//! - Molecules other than H2 are not listed. Where they form (log nH >= 1.0 and log T <= 4.0)
//!   the stages of C, N, O, F, Si, S and Cl sum to less than 1, down to 0.02 for carbon (CO)
//!   and below 0.001 for fluorine (HF) and chlorine (HCl) at log nH = 4, log T = 3.4 to 3.5.
//!   The rows are atoms and ions only.
//! - No dust depletion: the fractions are of the gas-phase element. Refractory elements (Ca, Al,
//!   Fe, Ti) can be mostly in grains, so solar-scaled columns of their ions are upper limits.
//! - The table gives fractions, not abundances. An element the simulation does not track per
//!   cell has to be scaled from its solar ratio with the cell metallicity.
//! - CLOUDY has no fitted dielectronic recombination rate for some low stages of Cl to Zn (one
//!   for Cl, 13 for Zn) and uses a mean over elements at the same charge
//!   (`ion_recomb_Badnell.cpp`, source `mean`; for five stages of Fe that mean plus Arnaud &
//!   Raymond 1992, source `mean+`), so those fractions are less certain.
//! - Ni II is not used for lines. Where hydrogen is partly neutral its balance is set by one
//!   estimated rate, Ni III + H -> Ni II + H+ (Kingdon & Ferland 1996), and CLOUDY has no reverse
//!   rate: a factor of 3 moves columns by up to 0.56 dex. At log nH = 1, log T = 4.5, z = 0, solar,
//!   log f is -0.33 here, -0.98 without charge exchange and -2.50 with the upper limit of the
//!   reverse rate (`scripts/trace_ni2_ion_balance.py`).
//! - A fraction at or below 1e-12 is stored as zero, and one u8 step is 0.047 dex.
//! - The limits of the 16-ion table apply unchanged: linear interpolation between five
//!   redshift nodes, and gas colder than 1e3 K evaluated at the grid edge
//!   ([`crate::ionization::REDSHIFT_GRID`]).

use crate::ionization::{InterpCoords4D, IonizationModel, RedshiftSlice, NH_LEN, T_LEN, Z_LEN, Z_RED_LEN};
use std::io::Read;
use std::sync::OnceLock;

static STAGES_GZ: &[u8] = include_bytes!("../data/cloudy_stages_c23_fg20.bin.gz");
const META: &str = include_str!("../data/cloudy_stages_c23_fg20_meta.json");

/// Bytes of one row: the `(z, nH, Z, T)` grid of the 16-ion tables.
const ROW_LEN: usize = Z_RED_LEN * NH_LEN * Z_LEN * T_LEN;

/// A row of the table. Only [`StageTable::row`] makes one, so it always indexes a stored row.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct StageRow(usize);

/// Stage fractions of every element the grid stored.
#[derive(Debug)]
pub struct StageTable {
    /// `(symbol, stages, first row)` in table order.
    elements: Vec<(String, u8, usize)>,
    data: Vec<u8>,
    source: String,
}

fn load(meta: &str, gz: &[u8]) -> Result<StageTable, String> {
    let meta: serde_json::Value =
        serde_json::from_str(meta).map_err(|e| format!("stage table meta: {e}"))?;
    let mut elements = Vec::new();
    let mut rows = 0usize;
    for e in meta["elements"]
        .as_array()
        .ok_or("stage table meta: no elements")?
    {
        let symbol = e["symbol"]
            .as_str()
            .ok_or("stage table meta: element without a symbol")?;
        let stages = match e["stages"].as_u64() {
            Some(n @ 1..=255) => n as u8,
            _ => return Err(format!("stage table meta: bad stage count for {symbol}")),
        };
        if elements.iter().any(|(s, _, _)| s == symbol) {
            return Err(format!("stage table meta: {symbol} listed twice"));
        }
        elements.push((symbol.to_string(), stages, rows));
        rows += stages as usize;
    }
    let mut data = Vec::with_capacity(rows * ROW_LEN);
    flate2::read::GzDecoder::new(gz)
        .read_to_end(&mut data)
        .map_err(|e| format!("stage table: {e}"))?;
    if rows == 0 || data.len() != rows * ROW_LEN {
        return Err(format!(
            "stage table: {} bytes for {rows} rows of {ROW_LEN}",
            data.len()
        ));
    }
    let source = meta["source"]
        .as_str()
        .ok_or("stage table meta: no source")?
        .to_string();
    Ok(StageTable {
        elements,
        data,
        source,
    })
}

/// The embedded table, decompressed on first use and kept for the life of the process.
pub fn stage_table() -> &'static StageTable {
    static TABLE: OnceLock<StageTable> = OnceLock::new();
    TABLE.get_or_init(|| load(META, STAGES_GZ).expect("embedded stage table"))
}

impl StageTable {
    /// Row of `element` (symbol, `"Mg"`) at spectroscopic `stage` (1 is the neutral atom).
    /// `("H2", 1)` is molecular hydrogen. `None` when the table does not hold that stage.
    pub fn row(&self, element: &str, stage: u8) -> Option<StageRow> {
        let (_, stages, first) = self.elements.iter().find(|(s, _, _)| s == element)?;
        if stage == 0 || stage > *stages {
            return None;
        }
        Some(StageRow(first + stage as usize - 1))
    }

    /// `(symbol, number of stages)` in table order (atomic number, with `H2` after `H`).
    pub fn elements(&self) -> impl Iterator<Item = (&str, u8)> {
        self.elements.iter().map(|(s, n, _)| (s.as_str(), *n))
    }

    /// The row's stored u8 grid, `(z, nH, Z, T)` in row-major order.
    pub fn row_u8(&self, row: StageRow) -> &[u8] {
        &self.data[row.0 * ROW_LEN..(row.0 + 1) * ROW_LEN]
    }

    /// `log10` of the stage fraction at `(log10 nH [cm^-3], log10 Z/Zsun, log10 T [K], z)`.
    /// `f64::NEG_INFINITY` below the table floor of -12.
    #[inline]
    pub fn log10_fraction(
        &self,
        row: StageRow,
        log_nh: f64,
        log_z_sun: f64,
        log_t: f64,
        redshift: f64,
    ) -> f64 {
        InterpCoords4D::from_log(log_nh, log_z_sun, log_t, redshift, self.model())
            .eval_log10_fraction_in(&self.data, row.0)
            .unwrap_or(f64::NEG_INFINITY)
    }

    /// The row at one redshift, for reading many cells: `slice.fraction(0, n_H, T, Z)` is
    /// [`Self::fraction`] there.
    pub(crate) fn at_redshift(&self, row: StageRow, redshift: f64) -> RedshiftSlice {
        RedshiftSlice::new(&self.data, &[row.0], redshift, self.model())
    }

    /// Stage fraction in `[0, 1]` at `(n_H [cm^-3], T [K], Z [Zsun], z)`.
    /// `0.0` for a non-finite or non-positive `n_H` or `T`.
    #[inline]
    pub fn fraction(
        &self,
        row: StageRow,
        n_h_cm3: f64,
        temp_k: f64,
        metallicity_zsun: f64,
        redshift: f64,
    ) -> f64 {
        InterpCoords4D::from_physical(n_h_cm3, temp_k, metallicity_zsun, redshift, self.model())
            .map_or(0.0, |c| c.eval_fraction_in(&self.data, row.0))
    }

    /// The ionisation model these rows belong to, for the label a spectrum must carry.
    pub const fn model(&self) -> IonizationModel {
        IonizationModel::Cloudy23Fg20
    }

    /// Provenance string of the table (CLOUDY version, background, abundances, shielding).
    pub fn source(&self) -> &str {
        &self.source
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn gz(bytes: &[u8]) -> Vec<u8> {
        let mut out = Vec::new();
        flate2::read::GzEncoder::new(bytes, flate2::Compression::fast())
            .read_to_end(&mut out)
            .unwrap();
        out
    }

    #[test]
    fn rows_follow_the_meta_layout() {
        let meta = r#"{"source": "s", "elements": [{"symbol": "H", "stages": 2}, {"symbol": "H2", "stages": 1}, {"symbol": "He", "stages": 3}]}"#;
        let mut data = vec![0u8; 6 * ROW_LEN];
        for (r, chunk) in data.chunks_mut(ROW_LEN).enumerate() {
            chunk.fill(r as u8 + 1);
        }
        let t = load(meta, &gz(&data)).unwrap();
        let first = |el, st| t.row(el, st).map(|r| t.row_u8(r)[0]);
        assert_eq!(first("H", 1), Some(1));
        assert_eq!(first("H", 2), Some(2));
        assert_eq!(first("H2", 1), Some(3));
        assert_eq!(first("He", 1), Some(4));
        assert_eq!(first("He", 3), Some(6));
        for (el, st) in [
            ("H", 3),
            ("H", 0),
            ("He", 4),
            ("H2", 2),
            ("Li", 1),
            ("h", 1),
        ] {
            assert_eq!(t.row(el, st), None, "{el} {st}");
        }
        assert_eq!(
            t.elements().collect::<Vec<_>>(),
            [("H", 2), ("H2", 1), ("He", 3)]
        );
    }

    #[test]
    fn a_table_that_does_not_match_its_meta_is_rejected() {
        let meta = |elements: &str| format!(r#"{{"source": "s", "elements": {elements}}}"#);
        let one = r#"[{"symbol": "H", "stages": 1}]"#;
        assert!(load(&meta(one), &gz(&vec![0u8; ROW_LEN])).is_ok());
        assert!(load(&meta(one), &gz(&vec![0u8; ROW_LEN - 1])).is_err());
        assert!(load(&meta(one), &gz(&vec![0u8; 2 * ROW_LEN])).is_err());
        assert!(load(&meta(one), b"not gzip").is_err());
        assert!(load(&meta("[]"), &gz(&[])).is_err());
        assert!(load(&meta(r#"[{"symbol": "H", "stages": 0}]"#), &gz(&[])).is_err());
        assert!(load(
            &meta(r#"[{"symbol": "H", "stages": 1}, {"symbol": "H", "stages": 1}]"#),
            &gz(&vec![0u8; 2 * ROW_LEN])
        )
        .is_err());
        assert!(load(
            r#"{"elements": [{"symbol": "H", "stages": 1}]}"#,
            &gz(&vec![0u8; ROW_LEN])
        )
        .is_err());
        assert!(load("{", &gz(&vec![0u8; ROW_LEN])).is_err());
    }
}
