//! Spectrum-by-spectrum comparison of HaloSight against published SALSA spectra.
//!
//! The fixture (`tests/data/salsa_tng50_z0p1_fixture.json.gz`, built by
//! `scripts/build_salsa_compare_fixture.py`) holds, for a few TNG50-1 z = 0.1 `n1000d2-fullbox`
//! sightlines, the published idealized SALSA optical depths (Nelson et al. 2025,
//! arXiv:2510.19904) and the raw snapshot fields of exactly the gas cells SALSA's ray tracer
//! intersected, with SALSA's own path lengths. HaloSight converts the raw fields, computes ion
//! densities from its embedded CLOUDY table and synthesizes the spectrum; the geometry is shared,
//! so the comparison tests unit conversion, ionization, kinematics/cosmology and Voigt synthesis.
//!
//! See `docs/VALIDATION_SALSA_SPECTRA.md` for the tolerances and why they are what they are.

use cgs_core::cosmology::FlatLcdmCosmology;
use cgs_core::ionization::{
    all_16_ion_densities, all_16_ion_densities_with_elements, ElementMassFractions, IonId,
    IonizationModel,
};
use cgs_core::raycast::RayCellSample;
use cgs_core::snapshot::{ElementAbundances, GasSnapshot};
use cgs_core::voigt::{synthesize_ion_spectrum, SynthesisConfig};
use serde_json::Value;

const FIXTURE: &str = concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/tests/data/salsa_tng50_z0p1_fixture.json.gz"
);
const C_KMS: f64 = 299_792.458;

// Raw TNG -> physical conversion, same constants and formulas as `scripts/hdf5_mmap_bridge.py`
// (HaloSight's HDF5 import path).
const PROTON_MASS_G: f64 = 1.672_621_923_69e-24;
const BOLTZMANN_K_ERG: f64 = 1.380_649e-16;
const UNIT_MASS_G: f64 = 1.989e43;
const UNIT_LENGTH_CM: f64 = 3.085_678e21;
const XH_DEFAULT: f64 = 0.76;
const Z_SOLAR: f64 = 0.0127;

/// Tolerances, fixed before the comparison was run (reasoning in the validation doc).
const TOL_DLOG_N: f64 = 0.15;
const TOL_DLOG_EW: f64 = 0.15;
const TOL_CENTROID_KMS: f64 = 3.0;
const TOL_FLUX_RMS: f64 = 0.05;

fn load_fixture() -> Value {
    let f = std::fs::File::open(FIXTURE).expect("fixture missing");
    serde_json::from_reader(flate2::read::GzDecoder::new(f)).expect("fixture is not valid JSON")
}

fn arr(v: &Value, key: &str) -> Vec<f64> {
    v[key]
        .as_array()
        .unwrap_or_else(|| panic!("missing array {key}"))
        .iter()
        .map(|x| x.as_f64().expect("number"))
        .collect()
}

fn num(v: &Value, key: &str) -> f64 {
    v[key]
        .as_f64()
        .unwrap_or_else(|| panic!("missing number {key}"))
}

#[derive(Clone, Copy, PartialEq)]
enum Abundances {
    /// Per-cell `GFM_Metals` element fractions, as SALSA uses for TNG.
    Tracked,
    /// `Z / Z_sun` times solar ratios: the ray caster before #1448, and still its fallback for
    /// snapshots without element fractions.
    SolarScaled,
    /// The live per-cell rule (`GasSnapshot::cell_ion_densities`, what `cast_ray` calls) on a
    /// snapshot stored as the HDF5 bridge stores it: f32 fields, element fractions and per-cell X_H.
    LivePath,
    /// As `LivePath` for a CGS1 cache written before X_H was stored (0.76 enters `n_X / n_H`).
    LivePathNoXh,
}

/// A snapshot holding one cell per ray sample, with the samples' `n_H`, `T`, `Z` and the given
/// element mass fractions, as CGS1 stores them (f32). Positions are unused by the per-cell rule.
fn snapshot_like_bridge(samples: &[RayCellSample], el: [&[f64]; 7], x_h: &[f64]) -> GasSnapshot {
    let n = samples.len();
    let col = |f: &dyn Fn(&RayCellSample) -> f64| samples.iter().map(|s| f(s) as f32).collect::<Vec<f32>>();
    let fr = |v: &[f64]| v.iter().map(|&x| x.max(0.0) as f32).collect::<Vec<f32>>();
    let mut meta = GasSnapshot::load_preset("cgm", Some(64)).expect("preset").meta;
    meta.format = cgs_core::SimFormat::NumpyNpz;
    GasSnapshot {
        meta,
        x_kpc: vec![0.0; n],
        y_kpc: vec![0.0; n],
        z_kpc: vec![0.0; n],
        vx_kms: vec![0.0; n],
        vy_kms: vec![0.0; n],
        vz_kms: vec![0.0; n],
        nh_cm3: col(&|s| s.nh_cm3),
        temp_k: col(&|s| s.temp_k),
        metallicity_zsun: col(&|s| s.z_zsun),
        hsml_kpc: vec![1.0; n],
        mass_msun: vec![1.0; n],
        x_hi: vec![0.0; n], // no H I in the fixture lines; keeps the table H I
        bx_ug: Vec::new(),
        by_ug: Vec::new(),
        bz_ug: Vec::new(),
        ne_cm3: Vec::new(),
        sfr_msun_yr: vec![0.0; n],
        dust_msun: Vec::new(),
        eeos_hi: None,
        stars: None,
        black_holes: None,
        element_abundances: Some(ElementAbundances {
            c_frac: fr(el[0]),
            n_frac: fr(el[1]),
            o_frac: fr(el[2]),
            ne_frac: fr(el[3]),
            mg_frac: fr(el[4]),
            si_frac: fr(el[5]),
            fe_frac: fr(el[6]),
            // the X_H the bridge built n_H with (same clamp as the bridge and `build_samples`)
            h_frac: x_h
                .iter()
                .map(|&x| if x > 0.3 && x <= 1.0 { x as f32 } else { XH_DEFAULT as f32 })
                .collect(),
        }),
    }
}

struct Cosmo {
    z: f64,
    a: f64,
    h: f64,
    model: FlatLcdmCosmology,
}

impl Cosmo {
    fn comoving_mpc(&self, z: f64) -> f64 {
        self.model.luminosity_distance_mpc(z) / (1.0 + z)
    }

    /// Redshift at comoving distance `s_cmpc` behind the box front (which sits at `self.z`),
    /// as SALSA does (temet `create_spectra_from_traced_rays`).
    fn z_at_offset(&self, s_cmpc: f64) -> f64 {
        let target = self.comoving_mpc(self.z) + s_cmpc;
        let mut z = self.z;
        for _ in 0..30 {
            let dz =
                (target - self.comoving_mpc(z)) * self.model.h0_kms_mpc * self.model.e_z(z) / C_KMS;
            z += dz;
            if dz.abs() < 1e-13 {
                break;
            }
        }
        z
    }
}

/// HaloSight ray samples for one sightline, with the line-of-sight velocity carrying the
/// Hubble flow so that a line at `v` appears at `lambda0 (1 + z_snap)(1 + v/c) = lambda0 (1 + z_eff)`.
fn build_samples(sl: &Value, c: &Cosmo, abund: Abundances) -> Vec<RayCellSample> {
    let cells = &sl["cells"];
    let dl = arr(cells, "dl_ckpc_h");
    let rho = arr(cells, "density");
    let u = arr(cells, "u");
    let xe = arr(cells, "xe");
    let zm = arr(cells, "z_metal");
    let vz = arr(cells, "vz");
    let el = |k: &str| arr(cells, &format!("x_{k}"));
    let (xh, xc, xn, xo, xne, xmg, xsi, xfe) = (
        el("H"),
        el("C"),
        el("N"),
        el("O"),
        el("Ne"),
        el("Mg"),
        el("Si"),
        el("Fe"),
    );
    let rho_to_cgs = UNIT_MASS_G / c.h / (UNIT_LENGTH_CM * c.a / c.h).powi(3);
    let mut out = Vec::with_capacity(dl.len());
    let mut cum_ckpc_h = 0.0;
    for i in 0..dl.len() {
        let x_h = if xh[i] > 0.3 && xh[i] <= 1.0 {
            xh[i]
        } else {
            XH_DEFAULT
        };
        let nh = (rho[i] * rho_to_cgs * x_h / PROTON_MASS_G).max(1e-12);
        let mu = 4.0 / (1.0 + 3.0 * x_h + 4.0 * x_h * xe[i]);
        let temp =
            ((2.0 / 3.0) * u[i] * 1e10 * mu * PROTON_MASS_G / BOLTZMANN_K_ERG).clamp(10.0, 1e10);
        let z_zsun = (zm[i] / Z_SOLAR).clamp(1e-6, 1e2);
        let ion_densities = match abund {
            Abundances::Tracked => all_16_ion_densities_with_elements(
                nh,
                temp,
                z_zsun,
                c.z,
                IonizationModel::Cloudy17Fg11,
                x_h,
                Some(ElementMassFractions {
                    c: xc[i].max(0.0),
                    n: xn[i].max(0.0),
                    o: xo[i].max(0.0),
                    ne: xne[i].max(0.0),
                    mg: xmg[i].max(0.0),
                    si: xsi[i].max(0.0),
                    fe: xfe[i].max(0.0),
                }),
            ),
            Abundances::SolarScaled => all_16_ion_densities(nh, temp, z_zsun, c.z),
            Abundances::LivePath | Abundances::LivePathNoXh => [0.0; 16], // filled below
        };
        // SALSA places each cell at the cumulative path length to its front face.
        let z_cosmo = c.z_at_offset(cum_ckpc_h / c.h / 1000.0);
        let z_dopp = vz[i] * c.a.sqrt() / C_KMS;
        let z_eff = (1.0 + z_dopp) * (1.0 + z_cosmo) - 1.0;
        let dl_kpc = dl[i] * c.a / c.h;
        out.push(RayCellSample {
            s_kpc: (cum_ckpc_h + 0.5 * dl[i]) * c.a / c.h,
            dl_kpc,
            v_los_kms: C_KMS * ((1.0 + z_eff) / (1.0 + c.z) - 1.0),
            nh_cm3: nh,
            temp_k: temp,
            z_zsun,
            cell_index: i,
            ion_densities,
        });
        cum_ckpc_h += dl[i];
    }
    if matches!(abund, Abundances::LivePath | Abundances::LivePathNoXh) {
        let mut snap = snapshot_like_bridge(&out, [&xc, &xn, &xo, &xne, &xmg, &xsi, &xfe], &xh);
        if abund == Abundances::LivePathNoXh {
            snap.element_abundances.as_mut().unwrap().h_frac.clear();
        }
        assert_eq!(snap.abundance_source(), cgs_core::snapshot::ABUNDANCE_SOURCE_TRACKED);
        // SALSA's published spectra were made with CLOUDY c17.03 / FG11, so the live rule is
        // evaluated with that table, not with the default model.
        let lut = cgs_core::ionization::FixedRedshiftCloudyLut::new(
            c.z,
            IonizationModel::Cloudy17Fg11,
            &cgs_core::ionization::ALL_IONS,
        );
        for (i, s) in out.iter_mut().enumerate() {
            s.ion_densities = snap.cell_ion_densities(i, c.z, Some(&lut));
        }
    }
    out
}

/// Largest per-cell `|log10(X_H / 0.76)|` on a sightline: the most by which a cache without
/// per-cell X_H may differ from the tracked reference, which uses each cell's X_H.
fn max_xh_term_dex(sl: &Value) -> f64 {
    arr(&sl["cells"], "x_H")
        .iter()
        .filter(|&&x| x > 0.3 && x <= 1.0)
        .map(|&x| (x / XH_DEFAULT).log10().abs())
        .fold(0.0, f64::max)
}

struct LineResult {
    index: i64,
    line: String,
    dlog_n: f64,
    dlog_ew: f64,
    centroid_kms: f64,
    flux_rms: f64,
    salsa_log_n: f64,
    salsa_ew: f64,
}

/// SALSA rest wavelengths [A] (temet `temet/spectra/util.py`, `lines` table). C IV differs from
/// HaloSight's Morton (2003) 1548.2040 A by 0.009 A (1.7 km/s), so each code's spectrum is put on
/// a velocity axis relative to its own rest wavelength before kinematics are compared.
fn salsa_wave0(line: &str) -> f64 {
    match line {
        "CIV_1548" => 1548.195,
        "OVI_1031" => 1031.9261,
        "MgII_2796" => 2796.3543,
        _ => panic!("no SALSA rest wavelength for {line}"),
    }
}

/// Absorbers: runs of pixels where either spectrum absorbs more than 2%, joined across gaps of up
/// to 5 pixels. Returns `(first, last)` pixel ranges.
fn absorbers(a_s: &[f64], a_h: &[f64]) -> Vec<(usize, usize)> {
    let mut out: Vec<(usize, usize)> = Vec::new();
    for k in 0..a_s.len() {
        if a_s[k] > 0.02 || a_h[k] > 0.02 {
            match out.last_mut() {
                Some(last) if k - last.1 <= 6 => last.1 = k,
                _ => out.push((k, k)),
            }
        }
    }
    out
}

fn compare_line(
    sl: &Value,
    line: &str,
    ion: IonId,
    c: &Cosmo,
    samples: &[RayCellSample],
) -> Option<LineResult> {
    let s = &sl["salsa"][line];
    let tau_salsa = arr(s, "tau");
    let w0 = num(s, "wave_first_a");
    let dw = num(s, "dwave_a");
    let ew_salsa = num(s, "ew_obs_a");
    let n_salsa = num(s, "n_cm2");
    let lam_ref = salsa_wave0(line) * (1.0 + c.z);
    // Output grid: SALSA's own pixel centres, widened to cover every cell of the ray.
    let pix = |v: f64| ((lam_ref * (1.0 + v / C_KMS) - w0) / dw).round() as i64;
    let (vmin, vmax) = samples.iter().fold((f64::MAX, f64::MIN), |(lo, hi), s| {
        (lo.min(s.v_los_kms), hi.max(s.v_los_kms))
    });
    let j_lo = pix(vmin - 300.0).min(0);
    let j_hi = pix(vmax + 300.0).max(tau_salsa.len() as i64 - 1);
    let n_pix = (j_hi - j_lo + 1) as usize;
    assert!(
        n_pix <= cgs_core::voigt::MAX_SYNTHESIS_PIXELS,
        "grid too large: {n_pix}"
    );
    let vel = |j: i64| C_KMS * ((w0 + j as f64 * dw) / lam_ref - 1.0);
    let cfg = SynthesisConfig {
        v_min_kms: vel(j_lo),
        v_max_kms: vel(j_hi),
        num_pixels: n_pix,
        b_turb_kms: 0.0, // SALSA adds no sub-grid turbulence
        resolving_power: None,
        lsf: None,
        redshift: 0.0,
        resolving_power_euv: None,
        resolving_power_xray: None,
        snr: None,
        noise_seed: 0,
        run_voigt_fit: false,
    };
    let spec = synthesize_ion_spectrum(ion, samples, &cfg);
    assert_eq!(spec.flux_true.len(), n_pix, "synthesis grid was clamped");

    let f_salsa: Vec<f64> = (0..n_pix)
        .map(|k| {
            let j = j_lo + k as i64;
            let t = if j >= 0 && (j as usize) < tau_salsa.len() {
                tau_salsa[j as usize]
            } else {
                0.0
            };
            (-t).exp()
        })
        .collect();
    let f_hs = &spec.flux_true;
    let ew_hs_obs = spec.ew_angstrom * (1.0 + c.z);
    if ew_salsa < 0.01 && ew_hs_obs < 0.01 {
        return None; // no absorption in either: nothing to compare spectrally
    }
    let a_s: Vec<f64> = f_salsa.iter().map(|f| 1.0 - f).collect();
    let a_h: Vec<f64> = f_hs.iter().map(|f| 1.0 - f).collect();
    let (mut ss, mut cnt) = (0.0, 0usize);
    for k in 0..n_pix {
        if a_s[k] > 0.01 || a_h[k] > 0.01 {
            ss += (a_h[k] - a_s[k]).powi(2);
            cnt += 1;
        }
    }
    // Largest centroid offset over absorbers holding at least one pixel of SALSA equivalent width.
    let mut centroid_kms: f64 = 0.0;
    for (lo, hi) in absorbers(&a_s, &a_h) {
        let (mut ws, mut vs, mut wh, mut vh) = (0.0, 0.0, 0.0, 0.0);
        for k in lo..=hi {
            let v = vel(j_lo + k as i64);
            ws += a_s[k];
            vs += a_s[k] * v;
            wh += a_h[k];
            vh += a_h[k] * v;
        }
        if ws >= 1.0 && wh > 0.0 {
            let d = vh / wh - vs / ws;
            if d.abs() > centroid_kms.abs() {
                centroid_kms = d;
            }
        }
    }
    Some(LineResult {
        index: sl["index"].as_i64().unwrap_or(-1),
        line: line.to_string(),
        dlog_n: spec.log10_n_cm2 - n_salsa.log10(),
        dlog_ew: (ew_hs_obs / ew_salsa).log10(),
        centroid_kms,
        flux_rms: (ss / cnt.max(1) as f64).sqrt(),
        salsa_log_n: n_salsa.log10(),
        salsa_ew: ew_salsa,
    })
}

fn run(abund: Abundances) -> Vec<LineResult> {
    let doc = load_fixture();
    let hd = &doc["header"];
    let c = Cosmo {
        z: num(hd, "redshift"),
        a: num(hd, "time"),
        h: num(hd, "hubble_param"),
        model: FlatLcdmCosmology {
            h0_kms_mpc: 100.0 * num(hd, "hubble_param"),
            omega_m: num(hd, "omega0"),
            omega_l: num(hd, "omega_lambda"),
        },
    };
    let lines = [
        ("CIV_1548", IonId::CIV),
        ("OVI_1031", IonId::OVI),
        ("MgII_2796", IonId::MgII),
    ];
    let mut out = Vec::new();
    for sl in doc["sightlines"].as_array().expect("sightlines") {
        let samples = build_samples(sl, &c, abund);
        for (line, ion) in lines {
            if let Some(r) = compare_line(sl, line, ion, &c, &samples) {
                out.push(r);
            }
        }
    }
    out
}

fn report(tag: &str, res: &[LineResult]) {
    println!("{tag}");
    println!(
        "index    line       logN_SALSA  dlogN   EW_SALSA[A]  dlogEW  max_dv_abs[km/s]  flux_rms"
    );
    for r in res {
        println!(
            "{:<8} {:<10} {:>10.2} {:>7.3} {:>12.3} {:>7.3} {:>13.2} {:>9.3}",
            r.index,
            r.line,
            r.salsa_log_n,
            r.dlog_n,
            r.salsa_ew,
            r.dlog_ew,
            r.centroid_kms,
            r.flux_rms
        );
    }
}

fn assert_within_tolerance(res: &[LineResult]) {
    // Pinned fixture: 3 sightlines x 3 lines, all absorbing; none may drop out silently.
    assert_eq!(res.len(), 9, "absorbing line comparisons in the fixture");
    let mut fails = Vec::new();
    for r in res {
        if r.dlog_n.abs() > TOL_DLOG_N
            || r.dlog_ew.abs() > TOL_DLOG_EW
            || r.centroid_kms.abs() > TOL_CENTROID_KMS
            || r.flux_rms > TOL_FLUX_RMS
        {
            fails.push(format!(
                "index {} {}: dlogN={:.3} dlogEW={:.3} dv={:.2} rms={:.3}",
                r.index, r.line, r.dlog_n, r.dlog_ew, r.centroid_kms, r.flux_rms
            ));
        }
    }
    assert!(fails.is_empty(), "outside tolerance:\n{}", fails.join("\n"));
}

/// Matched assumptions (tracked element abundances, as SALSA uses for TNG): every line with
/// absorption must agree with SALSA within the stated tolerances.
#[test]
fn salsa_published_spectra_match_with_tracked_abundances() {
    let res = run(Abundances::Tracked);
    report("HaloSight (tracked GFM_Metals abundances, per-cell X_H) vs SALSA", &res);
    // For the record only (see the validation doc): solar ratios x Z, the pre-#1448 ray caster.
    report(
        "HaloSight (solar-scaled abundances, fallback without element fractions) vs SALSA, not asserted",
        &run(Abundances::SolarScaled),
    );
    assert_within_tolerance(&res);
}

/// The live ray-caster rule (#1448): the per-cell ion densities `cast_ray` uses, on a snapshot
/// stored as the importer stores it, must pass the same SALSA tolerances and equal the tracked
/// reference up to f32 storage.
#[test]
fn salsa_published_spectra_match_on_live_ray_caster_path() {
    let live = run(Abundances::LivePath);
    report("HaloSight live ray-caster path (GasSnapshot::cell_ion_densities) vs SALSA", &live);
    assert_within_tolerance(&live);
    let tracked = run(Abundances::Tracked);
    for (l, t) in live.iter().zip(&tracked) {
        assert_eq!((l.index, &l.line), (t.index, &t.line));
        let d = l.dlog_n - t.dlog_n;
        assert!(d.abs() < 1e-4, "index {} {}: live - tracked = {d:.5} dex", l.index, l.line);
    }

    // A CGS1 cache from before X_H was stored uses 0.76: off by at most the X_H term.
    let old = run(Abundances::LivePathNoXh);
    report("HaloSight live path, cache without per-cell X_H (X_H = 0.76) vs SALSA, not asserted", &old);
    let doc = load_fixture();
    let sls = doc["sightlines"].as_array().expect("sightlines");
    for (o, t) in old.iter().zip(&tracked) {
        let sl = sls.iter().find(|s| s["index"].as_i64() == Some(o.index)).expect("sightline");
        let bound = max_xh_term_dex(sl) + 1e-4;
        let d = o.dlog_n - t.dlog_n;
        assert!(d.abs() <= bound, "index {} {}: {d:.4} dex > X_H bound {bound:.4}", o.index, o.line);
    }
}
