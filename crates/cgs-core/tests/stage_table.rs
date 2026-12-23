//! The all-stage CLOUDY c23.01 / FG20 table (`cgs_core::stage_table`).
//!
//! - the meta JSON describes the embedded bytes;
//! - the rows the app already ships are byte-identical, and read back with the same bits;
//! - stage fractions of an element sum to 1 within the u8 quantisation, except where
//!   molecules hold the element;
//! - the table reproduces direct single-model CLOUDY c23.01 runs.

use cgs_core::derived_cache::sha256_hex;
use cgs_core::ionization::{
    ion_fraction_cloudy_with_model, log10_ion_fraction_with_model, IonizationModel, ALL_IONS,
    CLOUDY_C23_FG20_PROVENANCE, LOGF_MAX, LOGF_MIN, NH_LEN, NH_MAX, NH_MIN, REDSHIFT_GRID, T_LEN,
    T_MAX, T_MIN, Z_LEN, Z_MAX, Z_MIN,
};
use cgs_core::stage_table::stage_table;
use std::collections::{BTreeMap, BTreeSet};

const META: &str = include_str!("../data/cloudy_stages_c23_fg20_meta.json");
const META_16: &str = include_str!("../data/cloudy_ions_c23_fg20_meta.json");
const IONS_16: &[u8] = include_bytes!("../data/cloudy_ions_16_c23_fg20.bin");
const IONS_EXTRA: &[u8] = include_bytes!("../data/cloudy_ions_extra_c23_fg20.bin");
const DIRECT: &str = include_str!("data/stage_table/direct_cloudy_c2301.tsv");

const ROW_LEN: usize = REDSHIFT_GRID.len() * NH_LEN * Z_LEN * T_LEN;
/// Half a u8 step: the most a stored node can differ from the value CLOUDY printed.
const HALF_STEP: f64 = (LOGF_MAX - LOGF_MIN) / 255.0 / 2.0;

/// The 16 engine ions in `IonId::index()` order, then the four stages of the extra table.
const SHIPPED: [(&str, &str, u8); 20] = [
    ("HI", "H", 1),
    ("OI", "O", 1),
    ("MgII", "Mg", 2),
    ("FeII", "Fe", 2),
    ("SiII", "Si", 2),
    ("CII", "C", 2),
    ("SiIII", "Si", 3),
    ("CIII", "C", 3),
    ("SiIV", "Si", 4),
    ("CIV", "C", 4),
    ("NV", "N", 5),
    ("OVI", "O", 6),
    ("NeVIII", "Ne", 8),
    ("OVII", "O", 7),
    ("OVIII", "O", 8),
    ("FeXVII", "Fe", 17),
    ("OII", "O", 2),
    ("OIII", "O", 3),
    ("NII", "N", 2),
    ("HII", "H", 2),
];

const ELEMENTS: [(&str, u8); 31] = [
    ("H", 2),
    ("H2", 1),
    ("He", 3),
    ("Li", 4),
    ("Be", 5),
    ("B", 6),
    ("C", 7),
    ("N", 8),
    ("O", 9),
    ("F", 10),
    ("Ne", 11),
    ("Na", 12),
    ("Mg", 13),
    ("Al", 14),
    ("Si", 15),
    ("P", 16),
    ("S", 17),
    ("Cl", 18),
    ("Ar", 19),
    ("K", 20),
    ("Ca", 21),
    ("Sc", 22),
    ("Ti", 23),
    ("V", 24),
    ("Cr", 25),
    ("Mn", 26),
    ("Fe", 27),
    ("Co", 28),
    ("Ni", 29),
    ("Cu", 30),
    ("Zn", 31),
];

/// The elements of the first all-stage table (113 rows with H2) and the sha256 of its bytes.
const FIRST_TEN: [&str; 11] = ["H", "H2", "He", "C", "N", "O", "Ne", "Mg", "Si", "S", "Fe"];
const FIRST_TEN_SHA256: &str = "f764263cefe401c4f0a100a89dab2eef1f7783b8eab13e59ffd4e40f6d208cc1";

#[test]
fn meta_describes_the_embedded_table() {
    let meta: serde_json::Value = serde_json::from_str(META).unwrap();
    let t = stage_table();
    assert_eq!(t.elements().collect::<Vec<_>>(), ELEMENTS);
    let rows: usize = ELEMENTS.iter().map(|e| e.1 as usize).sum();
    assert_eq!(rows, 496);

    let shape: Vec<usize> = meta["shape"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_u64().unwrap() as usize)
        .collect();
    assert_eq!(shape, [rows, REDSHIFT_GRID.len(), NH_LEN, Z_LEN, T_LEN]);
    let redshifts: Vec<f64> = meta["redshifts"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_f64().unwrap())
        .collect();
    assert_eq!(redshifts, REDSHIFT_GRID);
    let f = |k: &str| meta[k].as_f64().unwrap();
    assert_eq!(
        (f("nH_min"), f("nH_max"), f("nH_len")),
        (NH_MIN, NH_MAX, NH_LEN as f64)
    );
    assert_eq!(
        (f("Z_min"), f("Z_max"), f("Z_len")),
        (Z_MIN, Z_MAX, Z_LEN as f64)
    );
    assert_eq!(
        (f("T_min"), f("T_max"), f("T_len")),
        (T_MIN, T_MAX, T_LEN as f64)
    );
    assert_eq!((f("logf_min"), f("logf_max")), (LOGF_MIN, LOGF_MAX));

    let mut raw = Vec::with_capacity(rows * ROW_LEN);
    for (el, stages) in ELEMENTS {
        for stage in 1..=stages {
            raw.extend_from_slice(t.row_u8(t.row(el, stage).unwrap()));
        }
        assert!(
            t.row(el, 0).is_none() && t.row(el, stages + 1).is_none(),
            "{el}"
        );
    }
    assert_eq!(sha256_hex(&raw), meta["raw_sha256"].as_str().unwrap());

    // Same deck, executable and background as the 16-ion table (only the wall time of the second
    // run differs), and the label a spectrum made from these rows carries.
    let provenance = |json: &str| {
        let mut p = serde_json::from_str::<serde_json::Value>(json).unwrap()["provenance"].take();
        assert!(p
            .as_object_mut()
            .unwrap()
            .remove("model_wall_hours")
            .is_some());
        p
    };
    assert_eq!(provenance(META), provenance(META_16));
    assert_eq!(meta["source"].as_str().unwrap(), CLOUDY_C23_FG20_PROVENANCE);
    assert_eq!(t.source(), CLOUDY_C23_FG20_PROVENANCE);
    assert_eq!(t.model(), IonizationModel::Cloudy23Fg20);
}

#[test]
fn rows_the_app_already_ships_are_byte_identical() {
    let t = stage_table();
    assert_eq!(
        (IONS_16.len(), IONS_EXTRA.len()),
        (16 * ROW_LEN, 5 * ROW_LEN)
    );
    for (k, (name, el, stage)) in SHIPPED.into_iter().enumerate() {
        let shipped = if k < 16 {
            assert_eq!(ALL_IONS[k].spec().name, name);
            &IONS_16[k * ROW_LEN..(k + 1) * ROW_LEN]
        } else {
            &IONS_EXTRA[(k - 16) * ROW_LEN..(k - 15) * ROW_LEN]
        };
        assert!(
            t.row_u8(t.row(el, stage).unwrap()) == shipped,
            "{name} differs from ({el}, {stage})"
        );
    }
}

/// Growing the table from 10 to 30 elements changed no stage of the ten.
#[test]
fn the_first_ten_elements_are_byte_identical_to_the_table_they_shipped_in() {
    let t = stage_table();
    let mut raw = Vec::new();
    for (el, stages) in ELEMENTS.into_iter().filter(|e| FIRST_TEN.contains(&e.0)) {
        for stage in 1..=stages {
            raw.extend_from_slice(t.row_u8(t.row(el, stage).unwrap()));
        }
    }
    assert_eq!(raw.len(), 113 * ROW_LEN);
    assert_eq!(sha256_hex(&raw), FIRST_TEN_SHA256);
}

#[test]
fn a_shared_row_reads_back_with_the_bits_of_the_16_ion_reader() {
    let t = stage_table();
    let model = IonizationModel::Cloudy23Fg20;
    let mut seed = 0x2026_1222_u64;
    let mut unit = move || {
        seed = seed
            .wrapping_mul(6364136223846793005)
            .wrapping_add(1442695040888963407);
        (seed >> 11) as f64 / (1u64 << 53) as f64
    };
    // Off-node points, some outside every axis, then the grid corners and exact redshift nodes.
    let mut points: Vec<[f64; 4]> = (0..4000)
        .map(|_| {
            [
                -8.0 + 13.0 * unit(),
                -4.0 + 5.5 * unit(),
                2.5 + 7.0 * unit(),
                -0.2 + 3.7 * unit(),
            ]
        })
        .collect();
    for z in REDSHIFT_GRID {
        points.push([NH_MIN, Z_MIN, T_MIN, z]);
        points.push([NH_MAX, Z_MAX, T_MAX, z]);
        points.push([-3.1, -0.3, 5.47, z]);
    }
    let mut live = 0;
    for (k, ion) in ALL_IONS.into_iter().enumerate() {
        let row = t.row(SHIPPED[k].1, SHIPPED[k].2).unwrap();
        for [lnh, lz, lt, z] in points.iter().copied() {
            let got = t.log10_fraction(row, lnh, lz, lt, z);
            let want = log10_ion_fraction_with_model(ion, lnh, lz, lt, z, model);
            assert_eq!(
                got.to_bits(),
                want.to_bits(),
                "{ion:?} at ({lnh}, {lz}, {lt}, {z})"
            );
            let (nh, zsun, temp) = (10f64.powf(lnh), 10f64.powf(lz), 10f64.powf(lt));
            let got = t.fraction(row, nh, temp, zsun, z);
            let want = ion_fraction_cloudy_with_model(ion, nh, temp, zsun, z, model);
            assert_eq!(
                got.to_bits(),
                want.to_bits(),
                "{ion:?} at ({nh}, {zsun}, {temp}, {z})"
            );
            live += usize::from(got > 0.0);
        }
        assert_eq!(t.fraction(row, 0.0, 1e4, 1.0, 0.0), 0.0);
        assert_eq!(t.fraction(row, 1e-3, f64::NAN, 1.0, 0.0), 0.0);
    }
    assert!(live > 10_000, "only {live} samples above the floor");
}

#[test]
fn stage_fractions_sum_to_one_outside_the_molecular_corner() {
    let t = stage_table();
    let decode = |q: u8| {
        if q == 0 {
            0.0
        } else {
            10f64.powf(LOGF_MIN + (LOGF_MAX - LOGF_MIN) * q as f64 / 255.0)
        }
    };
    // CLOUDY's own stage sums close to 1.2e-3 (0.0006 dex); each stage is rounded by at most half a step.
    let tol = HALF_STEP + 0.0006;
    // Short sums inside the corner (log nH >= 1.0, log T <= 4.0): molecules hold the element.
    // Only fluorine (HF) is already short at log nH = 1.0, in 10 cells; the others start at 1.2.
    let short_in_corner = BTreeMap::from([
        ("C", 597),
        ("N", 411),
        ("O", 347),
        ("F", 1382),
        ("Si", 84),
        ("S", 71),
        ("Cl", 454),
    ]);
    let i_nh_corner = ((1.0 - NH_MIN) / (NH_MAX - NH_MIN) * (NH_LEN - 1) as f64).round() as usize;
    let i_t_corner = ((4.0 - T_MIN) / (T_MAX - T_MIN) * (T_LEN - 1) as f64).round() as usize;
    for (el, stages) in ELEMENTS {
        if el == "H2" {
            continue;
        }
        let mut sum = vec![0.0f64; ROW_LEN];
        let mut rows: Vec<_> = (1..=stages).map(|s| t.row(el, s).unwrap()).collect();
        if el == "H" {
            rows.push(t.row("H2", 1).unwrap());
        }
        for row in rows {
            for (s, &q) in sum.iter_mut().zip(t.row_u8(row)) {
                *s += decode(q);
            }
        }
        let mut short = 0;
        for (c, s) in sum.into_iter().enumerate() {
            let (i_nh, i_t) = (c / (Z_LEN * T_LEN) % NH_LEN, c % T_LEN);
            let off = s.log10().abs();
            if i_nh >= i_nh_corner && i_t <= i_t_corner {
                short += usize::from(off > tol);
                assert!(
                    s < 10f64.powf(tol),
                    "{el}: stage sum {s} above 1 at cell {c}"
                );
            } else {
                assert!(
                    off <= tol,
                    "{el}: stage sum {s} at cell {c} (nH index {i_nh}, T index {i_t})"
                );
            }
        }
        assert_eq!(
            short,
            short_in_corner.get(el).copied().unwrap_or(0),
            "{el}: short sums in the molecular corner"
        );
    }
}

#[test]
fn the_table_reproduces_direct_single_model_cloudy_runs() {
    let t = stage_table();
    let shipped: BTreeSet<(&str, u8)> = SHIPPED.iter().map(|s| (s.1, s.2)).collect();
    let mut rows = DIRECT.lines().filter(|l| !l.starts_with('#'));
    assert_eq!(
        rows.next(),
        Some("z\tlog_nh\tlog_z\tlog_t\telement\tstage\tlog10_f")
    );
    let mut models = BTreeSet::new();
    let mut new_above_floor: BTreeMap<&str, BTreeSet<u8>> = BTreeMap::new();
    let (mut above, mut below, mut worst) = (0, 0, 0.0f64);
    for line in rows {
        let c: Vec<&str> = line.split('\t').collect();
        assert_eq!(c.len(), 7, "{line}");
        let num = |i: usize| c[i].parse::<f64>().unwrap();
        let (z, lnh, lz, lt, el, stage, want) = (
            num(0),
            num(1),
            num(2),
            num(3),
            c[4],
            c[5].parse::<u8>().unwrap(),
            num(6),
        );
        models.insert(c[..4].join(" "));
        let row = t
            .row(el, stage)
            .unwrap_or_else(|| panic!("({el}, {stage}) is not in the table"));
        let got = t.log10_fraction(row, lnh, lz, lt, z);
        // Within half a step of the floor the stored value may be either side of it.
        if want >= LOGF_MIN + 2.0 * HALF_STEP {
            let off = (got - want).abs();
            assert!(
                off <= HALF_STEP + 1e-4,
                "({el}, {stage}) at ({z}, {lnh}, {lz}, {lt}): table {got:.4}, CLOUDY {want}"
            );
            worst = worst.max(off);
            above += 1;
            if !shipped.contains(&(el, stage)) {
                new_above_floor.entry(el).or_default().insert(stage);
            }
        } else if want <= LOGF_MIN - 2.0 * HALF_STEP {
            assert_eq!(
                got,
                f64::NEG_INFINITY,
                "({el}, {stage}) at ({z}, {lnh}, {lz}, {lt}): CLOUDY {want}"
            );
            below += 1;
        }
    }
    let new_stages: usize = new_above_floor.values().map(BTreeSet::len).sum();
    println!(
        "{} models, {above} values above the floor (worst {worst:.4} dex), {below} below; {new_stages} new stages: {new_above_floor:?}",
        models.len()
    );
    assert!(models.len() >= 12 && above >= 500 && below >= 100);
    // Every stage the app did not ship before is checked above the floor in at least one model.
    for (el, stages) in ELEMENTS {
        let new: usize = (1..=stages)
            .filter(|s| !shipped.contains(&(el, *s)))
            .count();
        assert_eq!(
            new_above_floor.get(el).map_or(0, BTreeSet::len),
            new,
            "{el}: new stages checked"
        );
    }
    assert_eq!(new_stages, 496 - 20);
}
