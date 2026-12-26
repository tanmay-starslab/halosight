//! The interpolated ion tables against CLOUDY itself, at cells that carry the columns.
//!
//! `data/ion_table_direct_cloudy.tsv` holds the direct models, the value of the linear rule used up to
//! 0.9.4 and the present one. `scripts/tests/test_ion_table_interp.py` reads the same file, so the Rust
//! and the Python copy of the rule are pinned to each other.
use cgs_core::ionization::{log10_ion_fraction_with_model, FixedRedshiftCloudyLut, IonId, IonizationModel, ALL_IONS};
use std::collections::BTreeMap;

const DATA: &str = include_str!("data/ion_table_direct_cloudy.tsv");

/// Mean and 95th percentile of the absolute value.
fn stats(e: &[f64]) -> (f64, f64) {
    let mut a: Vec<f64> = e.iter().map(|x| x.abs()).collect();
    a.sort_by(f64::total_cmp);
    (e.iter().sum::<f64>() / e.len() as f64, a[(a.len() * 95).div_ceil(100) - 1])
}

#[test]
fn interpolated_fractions_agree_with_direct_cloudy_models() {
    let mut groups: BTreeMap<(String, String), (Vec<f64>, Vec<f64>)> = BTreeMap::new();
    let mut slices = BTreeMap::new();
    for row in DATA.lines().filter(|l| l.starts_with("c23-fg20") || l.starts_with("c17-fg11")) {
        let c: Vec<&str> = row.split('\t').collect();
        let model = IonizationModel::from_name(c[0]).unwrap();
        let ion = IonId::from_name(c[1]).unwrap();
        let v: Vec<f64> = c[2..].iter().map(|x| x.parse().unwrap()).collect();
        let (z, nh, met, t, cloudy, linear, table) = (v[0], v[1], v[2], v[3], v[4], v[5], v[6]);
        let got = log10_ion_fraction_with_model(ion, nh, met, t, z, model);
        assert!((got - table).abs() < 2e-5, "{row}: {got}");
        // Rays, maps, cubes and surveys read the slice; it is the same rule.
        let slice = slices
            .entry((c[0], c[2]))
            .or_insert_with(|| FixedRedshiftCloudyLut::new(z, model, &ALL_IONS));
        assert!((slice.log10_ion_fraction_clamped(ion, nh, met, t) - got).abs() < 1e-11, "{row}");
        let g = groups.entry((c[0].into(), c[2].into())).or_default();
        g.0.push(linear - cloudy);
        g.1.push(got - cloudy);
    }
    assert_eq!(groups.len(), 7);
    for ((model, z), (old, new)) in &groups {
        assert!(new.len() >= 100, "{model} z = {z}: {}", new.len());
        let ((old_mean, old_p95), (mean, p95)) = (stats(old), stats(new));
        println!("{model} z={z}: mean {old_mean:+.4} -> {mean:+.4}, 95% {old_p95:.4} -> {p95:.4} dex");
        // One storage step is 0.047 dex. The linear rule fails both bounds at z = 0.1 and 0.25, and
        // the 95% bound at every redshift between nodes.
        assert!(mean.abs() < 0.005, "{model} z = {z}: mean {mean:+.4}");
        assert!(p95 < if z == "0" { 0.024 } else { 0.056 }, "{model} z = {z}: 95% {p95:.4}");
        assert!(p95 < 0.6 * old_p95, "{model} z = {z}: 95% {p95:.4}, linear {old_p95:.4}");
    }
}
