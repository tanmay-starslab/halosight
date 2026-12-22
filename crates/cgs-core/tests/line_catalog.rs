//! The HaloSight line list against its sources, the engine and the two public lists.
//!
//! `tests/data/line_catalog/` holds Trident 1.4.2 `lines.txt` verbatim (BSD-3), an extract of
//! temet 0.9.3 `spectra/util.py` (MIT) and the saved NIST ASD query outputs. Every line where
//! Trident or temet differs from the list is written, with its size, to
//! `disagreements_v1.tsv`; the test fails when that file no longer matches. After a
//! deliberate change to the list, rewrite it with `HALOSIGHT_BLESS_LINE_CATALOG=1`.

use cgs_core::ionization::ION_SPECS;
use cgs_core::line_catalog::{
    find_line, line_catalog, GammaKind, LineSource, LineSpec, LINE_LIST_ID,
};
use std::collections::{BTreeMap, BTreeSet};

const DIR: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/data/line_catalog");
const C_KMS: f64 = 299_792.458;
/// A listed line is the catalogue line of the same ion nearest in wavelength, within this.
const MATCH_TOL_A: f64 = 0.05;
const ROMAN: [&str; 28] = [
    "", "I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X", "XI", "XII", "XIII", "XIV",
    "XV", "XVI", "XVII", "XVIII", "XIX", "XX", "XXI", "XXII", "XXIII", "XXIV", "XXV", "XXVI",
    "XXVII",
];
/// The 112 atomic stages of the CLOUDY c23.01 / FG20 grid: every stage of ten elements.
const GRID: [(&str, u8); 10] = [
    ("H", 2),
    ("He", 3),
    ("C", 7),
    ("N", 8),
    ("O", 9),
    ("Ne", 11),
    ("Mg", 13),
    ("Si", 15),
    ("S", 17),
    ("Fe", 27),
];

/// Listed wavelengths that are not the line's vacuum wavelength: (list, ion, listed, meant, why).
const REDIRECTS: [(&str, &str, f64, f64, &str); 5] = [
    (
        "temet",
        "OI",
        998.7734,
        988.7734,
        "typo in temet (998 for 988)",
    ),
    (
        "temet",
        "AlI",
        2364.1647,
        2264.1647,
        "typo in temet (2364 for 2264)",
    ),
    (
        "temet",
        "ZnI",
        2138.5735,
        2139.2477,
        "temet lists the air wavelength",
    ),
    (
        "temet",
        "ZnII",
        2062.0012,
        2062.6604,
        "temet lists the air wavelength",
    ),
    (
        "temet",
        "ZnII",
        2025.4845,
        2026.1370,
        "temet lists the air wavelength",
    ),
];

struct Listed {
    list: &'static str,
    /// The entry as the list names it (`O VI 1031.912000`, `OVI 1031`).
    name: String,
    ion: String,
    in_grid: bool,
    lambda: f64,
    /// (text, value) as listed, so the report quotes the list exactly.
    f: (String, f64),
    gamma: (String, f64),
}

fn fixture(name: &str) -> String {
    std::fs::read_to_string(format!("{DIR}/{name}")).unwrap_or_else(|e| panic!("{name}: {e}"))
}

fn listed(
    list: &'static str,
    name: String,
    element: &str,
    stage: u8,
    lambda: &str,
    f: &str,
    gamma: &str,
) -> Listed {
    let num = |s: &str| {
        s.parse::<f64>()
            .unwrap_or_else(|_| panic!("{list} {name}: bad number `{s}`"))
    };
    Listed {
        list,
        ion: format!("{element}{}", ROMAN[stage as usize]),
        in_grid: GRID.iter().any(|(el, max)| *el == element && stage <= *max),
        lambda: num(lambda),
        f: (f.to_string(), num(f)),
        gamma: (gamma.to_string(), num(gamma)),
        name,
    }
}

/// Trident `lines.txt`: ion, wavelength, gamma, f, optional name. `split_whitespace` splits on
/// Unicode white space, so a no-break space inside a row does not change the ion or the number.
fn parse_trident(text: &str) -> Vec<Listed> {
    text.lines()
        .filter(|l| !l.starts_with('#') && !l.trim().is_empty())
        .map(|l| {
            let t: Vec<&str> = l.split_whitespace().collect();
            let stage = ROMAN
                .iter()
                .position(|r| *r == t[1])
                .unwrap_or_else(|| panic!("ion stage in `{l}`")) as u8;
            listed(
                "trident",
                format!("{} {} {}", t[0], t[1], t[2]),
                t[0],
                stage,
                t[2],
                t[4],
                t[3],
            )
        })
        .collect()
}

/// The temet extract: name, element, stage, wave0_A, f, gamma, Elow.
fn parse_temet(text: &str) -> Vec<Listed> {
    text.lines()
        .filter(|l| !l.starts_with('#') && !l.starts_with("name\t"))
        .map(|l| {
            let t: Vec<&str> = l.split('\t').collect();
            listed(
                "temet",
                t[0].to_string(),
                t[1],
                t[2].parse().unwrap(),
                t[3],
                t[4],
                t[5],
            )
        })
        .collect()
}

fn both_lists() -> Vec<Listed> {
    let mut all = parse_trident(&fixture("trident_lines_v1.4.2.txt"));
    all.extend(parse_temet(&fixture("temet_lines_v0.9.3.tsv")));
    all
}

/// The catalogue row a listed line corresponds to, and the redirect reason if one applied.
fn row_for(l: &Listed) -> (&'static LineSpec, &'static str) {
    let redirect = REDIRECTS
        .iter()
        .find(|r| r.0 == l.list && r.1 == l.ion && (r.2 - l.lambda).abs() < 1e-9);
    let want = redirect.map_or(l.lambda, |r| r.3);
    let row = line_catalog()
        .iter()
        .filter(|c| c.ion() == l.ion)
        .min_by(|a, b| {
            (a.lambda_a - want)
                .abs()
                .total_cmp(&(b.lambda_a - want).abs())
        })
        .unwrap_or_else(|| panic!("{} {}: ion not in the list", l.list, l.name));
    assert!(
        (row.lambda_a - want).abs() <= MATCH_TOL_A,
        "{} {}: nearest line is {}",
        l.list,
        l.name,
        row.id
    );
    (row, redirect.map_or("", |r| r.4))
}

#[test]
fn list_is_well_formed() {
    let lines = line_catalog();
    assert_eq!(LINE_LIST_ID, "halosight-v1");
    assert_eq!(lines.len(), 320);
    let count = |src| lines.iter().filter(|l| l.source == src).count();
    assert_eq!(
        (
            count(LineSource::Morton2003),
            count(LineSource::Verner1996),
            count(LineSource::NistAsd)
        ),
        (234, 75, 11)
    );
    assert_eq!(lines.iter().filter(|l| l.multiplet).count(), 33);
    assert_eq!(lines.iter().filter(|l| !l.from_ground_level()).count(), 40);
    assert_eq!(
        lines
            .iter()
            .filter(|l| l.gamma_kind == GammaKind::Total)
            .count(),
        141
    );
    // Morton's Gamma is the only total damping constant in the sources.
    assert!(lines
        .iter()
        .all(|l| l.gamma_kind == GammaKind::SingleBranch || l.source == LineSource::Morton2003));

    let mut mass: BTreeMap<&str, f64> = BTreeMap::new();
    let mut by_integer: BTreeMap<(&str, u64), Vec<&LineSpec>> = BTreeMap::new();
    for l in lines {
        assert!(
            l.lambda_a > 0.0 && l.f_osc > 0.0 && l.gamma_s > 0.0 && l.mass_amu > 0.0,
            "{}",
            l.id
        );
        assert!((1..=27).contains(&l.stage), "{}", l.id);
        assert_eq!(
            l.ion(),
            format!("{}{}", l.element, ROMAN[l.stage as usize]),
            "{}",
            l.id
        );
        assert_eq!(
            *mass.entry(l.element).or_insert(l.mass_amu),
            l.mass_amu,
            "one mass per element: {}",
            l.id
        );
        assert!(l.source_ref.contains(':'), "{}", l.id);
        assert_eq!(find_line(l.id), Some(l), "ids are unique: {}", l.id);
        by_integer
            .entry((l.ion(), l.lambda_a as u64))
            .or_default()
            .push(l);
    }
    assert_eq!(mass.len(), 19);
    assert_eq!(
        by_integer
            .keys()
            .map(|k| k.0)
            .collect::<BTreeSet<_>>()
            .len(),
        63,
        "ion stages"
    );

    // Id rule: the wavelength cut (not rounded) to the fewest decimals that separate the
    // lines of one ion sharing the integer part.
    let cut = |l: &LineSpec, digits: usize| {
        let text = format!("{:.7}", l.lambda_a);
        let dot = text.find('.').unwrap();
        if digits == 0 {
            text[..dot].to_string()
        } else {
            text[..=dot + digits].to_string()
        }
    };
    for group in by_integer.values() {
        let distinct = |d: usize| {
            group
                .iter()
                .map(|l| cut(l, d))
                .collect::<BTreeSet<_>>()
                .len()
                == group.len()
        };
        let digits = (0..7).find(|d| distinct(*d)).expect("separable");
        for l in group {
            assert_eq!(l.id, format!("{}_{}", l.ion(), cut(l, digits)));
        }
    }
    assert!(
        find_line("HI_1025").is_some() && find_line("HI_1026").is_none(),
        "cut, not rounded"
    );

    // Order: atomic number (through the mass), stage, wavelength.
    assert!(lines.windows(2).all(|w| {
        (w[0].mass_amu, w[0].stage, w[0].lambda_a) < (w[1].mass_amu, w[1].stage, w[1].lambda_a)
    }));
}

/// Each NIST row equals the row of the saved query output it names.
#[test]
fn nist_rows_match_the_saved_queries() {
    let nist: Vec<&LineSpec> = line_catalog()
        .iter()
        .filter(|l| l.source == LineSource::NistAsd)
        .collect();
    assert_eq!(
        nist.iter().filter(|l| l.ion() == "HI").count(),
        9,
        "H I Lyman 32 to 40"
    );
    for l in nist {
        let (file, row) = l.source_ref.split_once(':').unwrap();
        let text = fixture(file);
        let mut rows = text.lines();
        let header: Vec<&str> = rows.next().unwrap().split('\t').collect();
        let cells: Vec<&str> = rows
            .nth(row.parse::<usize>().unwrap() - 2)
            .unwrap()
            .split('\t')
            .collect();
        let cell = |name: &str| {
            let i = header
                .iter()
                .position(|h| *h == name)
                .unwrap_or_else(|| panic!("{file}: no {name}"));
            cells[i]
                .trim_matches(|c| "=\"[]() ".contains(c))
                .parse::<f64>()
                .ok()
        };
        let lambda = cell("ritz_wl_vac(A)").or_else(|| cell("obs_wl_vac(A)"));
        assert_eq!(lambda, Some(l.lambda_a), "{} wavelength", l.id);
        assert_eq!(cell("fik"), Some(l.f_osc), "{} f", l.id);
        assert_eq!(cell("Aki(s^-1)"), Some(l.gamma_s), "{} A", l.id);
        assert_eq!(
            cell("Ei(cm-1)"),
            Some(l.e_lower_cm1),
            "{} lower level",
            l.id
        );
    }
    let fe17 = find_line("FeXVII_15").unwrap();
    assert_eq!(
        (fe17.f_osc, fe17.gamma_s, fe17.source),
        (2.31, 2.28e13, LineSource::NistAsd)
    );
    assert!(
        !find_line("OI_922").unwrap().from_ground_level(),
        "O I 922.008 absorbs from 2p4 1D"
    );
}

/// The 16 engine lines are in the list with the engine's own numbers.
#[test]
fn engine_lines_are_in_the_list() {
    let mut wavelength_offsets = Vec::new();
    for spec in &ION_SPECS {
        let row = line_catalog()
            .iter()
            .filter(|l| l.ion() == spec.name)
            .min_by(|a, b| {
                (a.lambda_a - spec.lambda_a)
                    .abs()
                    .total_cmp(&(b.lambda_a - spec.lambda_a).abs())
            })
            .unwrap_or_else(|| panic!("{} is not in the list", spec.name));
        let dv = (row.lambda_a / spec.lambda_a - 1.0) * C_KMS;
        let df = (row.f_osc / spec.f_osc - 1.0) * 100.0;
        let dg = (row.gamma_s / spec.gamma_s - 1.0) * 100.0;
        println!(
            "{:7} {:13} dv {dv:+7.2} km/s  f {df:+5.2}%  gamma {dg:+5.2}%",
            spec.name, row.id
        );
        assert!(
            df.abs() < 0.3,
            "{} f: {} against {}",
            spec.name,
            spec.f_osc,
            row.f_osc
        );
        assert!(
            dg.abs() < 0.4,
            "{} gamma: {} against {}",
            spec.name,
            spec.gamma_s,
            row.gamma_s
        );
        assert_eq!(row.mass_amu, spec.mass_amu, "{} mass", spec.name);
        assert!(row.from_ground_level(), "{}", row.id);
        if dv.abs() > 0.05 {
            wavelength_offsets.push((spec.name, row.id, (dv * 10.0).round() / 10.0));
        }
    }
    // The engine has 15.014 A for Fe XVII; NIST ASD has 15.015.
    assert_eq!(wavelength_offsets, [("FeXVII", "FeXVII_15", 20.0)]);
}

/// Every line of both lists is in the catalogue, once.
#[test]
fn covers_trident_and_temet() {
    let all = both_lists();
    let mut used = BTreeSet::new();
    for (list, total, distinct, in_grid) in [("trident", 213, 212, 197), ("temet", 174, 174, 123)] {
        let lines: Vec<&Listed> = all.iter().filter(|l| l.list == list).collect();
        let ids: Vec<&str> = lines.iter().map(|l| row_for(l).0.id).collect();
        used.extend(ids.iter().copied());
        assert_eq!(lines.len(), total, "{list} lines");
        assert_eq!(
            lines.iter().filter(|l| l.in_grid).count(),
            in_grid,
            "{list} lines of the 112 grid stages"
        );
        assert_eq!(
            ids.iter().collect::<BTreeSet<_>>().len(),
            distinct,
            "{list}: distinct catalogue lines"
        );
    }
    // Trident repeats O III 835.289 (rows 95 and 96 of lines.txt).
    let trident: Vec<&Listed> = all.iter().filter(|l| l.list == "trident").collect();
    assert_eq!(
        trident
            .iter()
            .filter(|l| row_for(l).0.id == "OIII_835")
            .count(),
        2
    );
    assert_eq!(
        parse_trident(&fixture("trident_lines_v1.4.2.txt"))
            .iter()
            .map(|l| &l.ion)
            .collect::<BTreeSet<_>>()
            .len(),
        42
    );

    // Lines in neither list: the UI's Ne IX and the unresolved O VIII doublet the engine uses.
    let extra: Vec<&str> = line_catalog()
        .iter()
        .map(|l| l.id)
        .filter(|id| !used.contains(id))
        .collect();
    assert_eq!(extra, ["OVIII_18.968", "NeIX_13"]);
}

/// A locally edited Trident list was seen with no-break spaces (U+00A0) in its two Mg II rows.
#[test]
fn trident_rows_with_no_break_spaces_parse() {
    let rows =
        "Mg II\u{a0}         2796.352000    2.612000e+08    6.123000e-01\tMg II 2796          \n\
                Mg II          2803.531000    2.592000e+08    3.054000e-01\u{a0} \tMg II 2804\n";
    let parsed = parse_trident(rows);
    assert_eq!(
        parsed
            .iter()
            .map(|l| (l.ion.as_str(), l.f.1))
            .collect::<Vec<_>>(),
        [("MgII", 0.6123), ("MgII", 0.3054)]
    );
    assert_eq!(row_for(&parsed[0]).0.id, "MgII_2796");
    assert_eq!(row_for(&parsed[1]).0.id, "MgII_2803");
    // Splitting on ASCII white space only would read a different ion and an unparsable f.
    let ascii: Vec<Vec<&str>> = rows
        .lines()
        .map(|l| l.split_ascii_whitespace().collect())
        .collect();
    assert_eq!(ascii[0][1], "II\u{a0}");
    assert!(ascii[1][4].parse::<f64>().is_err());
}

/// Every disagreement with Trident and temet, with its size, pinned in `disagreements_v1.tsv`.
#[test]
fn disagreements_with_trident_and_temet_are_pinned() {
    let all = both_lists();
    let mut report = vec![
        "# Lines where Trident 1.4.2 or temet 0.9.3 differ from halosight-v1: wavelength by more than".to_string(),
        "# 1 km/s, f by more than 5%, gamma by more than 20%. difference = listed against catalogue.".to_string(),
        "# Written by crates/cgs-core/tests/line_catalog.rs (HALOSIGHT_BLESS_LINE_CATALOG=1); do not edit.".to_string(),
        "list\tlisted_line\tcatalogue_id\tquantity\tlisted\tcatalogue\tdifference\tnote".to_string(),
    ];
    let mut counts: BTreeMap<(&str, &str), usize> = BTreeMap::new();
    for l in &all {
        let (row, redirect) = row_for(l);
        let mut add = |quantity: &'static str,
                       listed: &str,
                       catalogue: f64,
                       difference: String,
                       note: &str| {
            *counts.entry((l.list, quantity)).or_default() += 1;
            report.push(format!(
                "{}\t{}\t{}\t{quantity}\t{listed}\t{catalogue}\t{difference}\t{note}",
                l.list, l.name, row.id
            ));
        };
        let dv = (l.lambda / row.lambda_a - 1.0) * C_KMS;
        if dv.abs() > 1.0 {
            add(
                "lambda_A",
                &l.lambda.to_string(),
                row.lambda_a,
                format!("{dv:+.1} km/s"),
                redirect,
            );
        }
        let df = (l.f.1 / row.f_osc - 1.0) * 100.0;
        if df.abs() > 5.0 {
            add(
                "f",
                &l.f.0,
                row.f_osc,
                format!("{df:+.1}%"),
                if row.from_ground_level() {
                    ""
                } else {
                    "excited lower level"
                },
            );
        }
        let dg = (l.gamma.1 / row.gamma_s - 1.0) * 100.0;
        if dg.abs() > 20.0 {
            let kind = if row.gamma_kind == GammaKind::Total {
                "catalogue gamma is the total"
            } else {
                "catalogue gamma is A_ki"
            };
            add(
                "gamma_s",
                &l.gamma.0,
                row.gamma_s,
                format!("{dg:+.1}%"),
                kind,
            );
        }
    }
    println!("{}", report.join("\n"));
    let expected: BTreeMap<(&str, &str), usize> = [
        (("temet", "f"), 17),
        (("temet", "gamma_s"), 57),
        (("temet", "lambda_A"), 10),
        (("trident", "f"), 63),
        (("trident", "gamma_s"), 78),
        (("trident", "lambda_A"), 15),
    ]
    .into();
    assert_eq!(counts, expected);

    let text = report.join("\n") + "\n";
    let path = format!("{DIR}/disagreements_v1.tsv");
    if std::env::var_os("HALOSIGHT_BLESS_LINE_CATALOG").is_some() {
        std::fs::write(&path, &text).unwrap();
    }
    assert!(
        fixture("disagreements_v1.tsv") == text,
        "{path} is out of date (see the printed table)"
    );

    // The two lists against each other, on the lines both hold (the reason neither is adopted).
    let (mut shared, mut differ) = (0, 0);
    let trident: BTreeMap<&str, &Listed> = all
        .iter()
        .filter(|l| l.list == "trident")
        .map(|l| (row_for(l).0.id, l))
        .collect();
    for e in all.iter().filter(|l| l.list == "temet") {
        if let Some(t) = trident.get(row_for(e).0.id) {
            shared += 1;
            differ += usize::from(
                (t.f.1 / e.f.1 - 1.0).abs() > 0.05 || (t.gamma.1 / e.gamma.1 - 1.0).abs() > 0.20,
            );
        }
    }
    assert_eq!((shared, differ), (68, 32));
}
