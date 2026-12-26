//! Every result has the same bits on 1, 3, 4, 16 and 32 threads: rays, spectra, fits, maps and surveys.

use cgs_core::frame::{solve_galaxy_frame, FrameOpts};
use cgs_core::maps::{
    render_field_map, render_panel_grid, render_stellar_composite, MapField, MapMethod, MapRequest, MapWeight, PanelGridRequest,
    PanelKind, StellarCompositeRequest,
};
use cgs_core::projections::{project_multi_messenger_maps_with, ProjectionCamera, ProjectionConfig, ProjectionMapKind};
use cgs_core::raycast::RaySpec;
use cgs_core::snapshot::{GasSnapshot, SimFormat, StarParticles};
use cgs_core::sph_deposit::{Deposition, SphKernel};
use cgs_core::survey::{cast_sightline_survey, cast_survey_absorber_catalog, SurveyAbsorberCatalogConfig, SurveyConfig};
use cgs_core::voigt::{synthesize_all_16_ions, SynthesisConfig};
use cgs_core::voigt_fit::{fit_voigt_lm, VoigtLmRequest};
use cgs_core::{IonId, SpatialIndex};
use serde::Serialize;
use serde_json::{json, Value};
use std::time::Instant;

const POOLS: [usize; 5] = [1, 3, 4, 16, 32];

/// `v` without its timings. JSON keeps every bit of a float.
fn text(v: impl Serialize) -> String {
    fn strip(v: &mut Value) {
        match v {
            Value::Object(m) => {
                m.retain(|k, _| !k.ends_with("_ms") && k != "threads");
                m.values_mut().for_each(strip);
            }
            Value::Array(a) => a.iter_mut().for_each(strip),
            _ => {}
        }
    }
    let mut v = serde_json::to_value(v).unwrap();
    strip(&mut v);
    v.to_string()
}

/// Every product with its name, and the seconds it took. `fits`: how many rays are fitted, and whether in all ions.
fn products(s: &GasSnapshot, half: f64, n_pix: usize, fits: (usize, bool)) -> Vec<(String, String, f64)> {
    let mut out = Vec::new();
    let mut add = |name: String, f: &mut dyn FnMut() -> String| {
        let t = Instant::now();
        let r = f();
        out.push((name, r, t.elapsed().as_secs_f64()));
    };
    let index = SpatialIndex::build(s);
    let c = s.effective_center_kpc();
    let rays: Vec<_> = (0..8)
        .map(|i| {
            let origin = [c[0] + half * (0.02 + 0.03 * i as f64), c[1] + 0.01 * half, c[2] - half];
            let ray = RaySpec {
                origin_kpc: origin,
                direction: [0.0, 0.0, 1.0],
                length_kpc: 2.0 * half,
                step_kpc: None,
                num_samples: None,
                redshift: None,
                hubble_flow: false,
            };
            index.cast_ray(s, &ray)
        })
        .collect();
    add("rays".into(), &mut || text(&rays));
    let mut spectra = Vec::new();
    add("spectra and their fits".into(), &mut || {
        spectra = rays.iter().map(|r| synthesize_all_16_ions(&r.samples, &SynthesisConfig { run_voigt_fit: fits.1, ..Default::default() })).collect();
        text(&spectra)
    });
    add("fits".into(), &mut || {
        text(spectra.iter().take(fits.0).map(|sp| {
            let tr: Vec<_> = sp.iter().filter(|x| (fits.1 && x.ion == IonId::HI) || [IonId::CIV, IonId::OVI].contains(&x.ion)).map(|x| {
                json!({"lambda_rest_a": x.lambda_a, "vel_kms": x.velocity_kms, "flux": x.flux_observed, "flux_err": x.flux_err,
                       "line_id": match x.ion { IonId::HI => "HI_1216", IonId::CIV => "CIV_1548", _ => "OVI_1032" }})
            }).collect();
            let req: VoigtLmRequest = serde_json::from_value(json!({"transitions": tr})).unwrap();
            serde_json::to_value(fit_voigt_lm(&req)).unwrap()
        }).collect::<Vec<_>>())
    });
    let camera = ProjectionCamera::from_view_name(s, "faceon");
    let fields = [("nH", MapMethod::Column), ("T", MapMethod::Weighted), ("OVI", MapMethod::Column), ("vel_sigma_los", MapMethod::Weighted),
                  ("vlos", MapMethod::Slice { thickness_kpc: 0.2 * half }), ("T", MapMethod::MaxIp), ("nH", MapMethod::Histo), ("T", MapMethod::TemetMaxIp)];
    let field = |f: &str| MapField::from_name(f).unwrap_or_else(|| panic!("field {f}"));
    for (f, method) in fields {
        for deposition in [Deposition::Fast, Deposition::Exact(SphKernel::CubicSpline)] {
            add(format!("map {f} {} {deposition:?}", method.name()), &mut || {
                let req = MapRequest {
                    field: field(f), weight: MapWeight::Mass, method, camera, half_extent_kpc: half, box_rvir: None, depth_kpc: None,
                    n_pix, deposition, model: Default::default(),
                };
                text(render_field_map(s, &req).unwrap())
            });
        }
    }
    let stars = PanelKind::StarsGri { dust_screen: true, asinh_q: 8.0, stretch: 0.0, minimum: 0.0 };
    let mut panels: Vec<_> = fields.iter().take(4).map(|&(f, method)| PanelKind::Field { field: field(f), weight: MapWeight::Mass, method }).collect();
    if s.stars.is_some() {
        panels.push(stars);
        add("stars with dust".into(), &mut || {
            let req = StellarCompositeRequest {
                camera, half_extent_kpc: half, box_rvir: None, depth_kpc: None, n_pix, dust_screen: true, asinh_q: 8.0, stretch: 0.0, minimum: 0.0,
            };
            text(render_stellar_composite(s, &req).unwrap())
        });
    }
    add("panel grid".into(), &mut || {
        let req = PanelGridRequest {
            panels: panels.clone(), camera, half_extent_kpc: half, box_rvir: None, depth_kpc: None, resolution: n_pix.min(512),
            deposition: Deposition::Fast, model: Default::default(),
        };
        text(render_panel_grid(s, &req).unwrap())
    });
    add("projections".into(), &mut || {
        use ProjectionMapKind::*;
        let cfg = ProjectionConfig {
            maps: vec![XraySoftSb, Tsl, ComptonY, Ksz, FrbDm, HiColumn, HiMoment1, IonColumn(IonId::OVI)],
            size: n_pix.min(512), half_extent_kpc: half, camera, ionization_model: Default::default(),
        };
        text(project_multi_messenger_maps_with(s, &cfg, Deposition::Fast))
    });
    let survey = SurveyConfig { n_rays: 8, ..Default::default() };
    add("survey".into(), &mut || text(cast_sightline_survey(s, &index, &survey)));
    add("survey absorbers".into(), &mut || {
        text(cast_survey_absorber_catalog(s, &index, &SurveyAbsorberCatalogConfig { survey, ..Default::default() }))
    });
    add("frame".into(), &mut || text(solve_galaxy_frame(s, &FrameOpts::default())));
    out
}

/// Names of the products whose text differs between pools, or between two runs on one pool.
fn differing(load: impl Fn() -> GasSnapshot + Sync, half: f64, n_pix: usize, fits: (usize, bool)) -> Vec<String> {
    let mut bad = Vec::new();
    let mut first: Option<Vec<(String, String, f64)>> = None;
    for (run, n) in POOLS.into_iter().chain([32]).enumerate() {
        let pool = rayon::ThreadPoolBuilder::new().num_threads(n).build().unwrap();
        let got = pool.install(|| products(&load(), half, n_pix, fits));
        if std::env::var_os("CGS_THREAD_TIMES").is_some() {
            got.iter().for_each(|(name, _, t)| println!("TIME {n} {name} {t:.4}"));
        }
        match &first {
            None => first = Some(got),
            Some(want) => {
                assert_eq!(want.len(), got.len());
                bad.extend(want.iter().zip(&got).filter(|(a, b)| a.1 != b.1).map(|(a, _)| format!("{} on {n} threads (run {run})", a.0)));
            }
        }
    }
    bad
}

#[test]
fn results_have_the_same_bits_on_any_number_of_threads() {
    let load = || {
        let mut s = GasSnapshot::generate_synthetic_cgm(20_000, 7);
        // every star sits on a gas cell
        let n = 10_000;
        s.stars = Some(StarParticles {
            x_kpc: s.x_kpc[..n].to_vec(), y_kpc: s.y_kpc[..n].to_vec(), z_kpc: s.z_kpc[..n].to_vec(), hsml_kpc: s.hsml_kpc[..n].to_vec(),
            lum_g: s.mass_msun[..n].to_vec(), lum_r: s.hsml_kpc[..n].to_vec(), lum_i: s.temp_k[..n].to_vec(), ..Default::default()
        });
        s
    };
    let bad = differing(load, 150.0, 32, (1, false));
    assert!(bad.is_empty(), "bits follow the threads: {bad:#?}");
}

/// Grid codes deposit exact cell projections, a path of its own.
#[test]
fn maps_of_a_grid_code_have_the_same_bits_on_any_number_of_threads() {
    let (m, dx) = (32usize, 4.0_f64);
    let mut s = GasSnapshot::generate_synthetic_cgm(m * m * m, 7);
    s.meta.format = SimFormat::Ramses;
    let at = |i: usize| ((i as f64 + 0.5 - 0.5 * m as f64) * dx) as f32;
    for i in 0..s.len() {
        (s.x_kpc[i], s.y_kpc[i], s.z_kpc[i], s.hsml_kpc[i]) = (at(i % m), at((i / m) % m), at(i / (m * m)), dx as f32);
    }
    let camera = ProjectionCamera::from_angles(33.0, 21.0, 0.0);
    let maps = |n: usize| {
        let pool = rayon::ThreadPoolBuilder::new().num_threads(n).build().unwrap();
        pool.install(|| {
            [("nH", MapMethod::Column), ("T", MapMethod::Weighted), ("vel_sigma_los", MapMethod::Weighted)].map(|(f, method)| {
                let req = MapRequest {
                    field: MapField::from_name(f).unwrap(), weight: MapWeight::Mass, method, camera, half_extent_kpc: 70.0, box_rvir: None,
                    depth_kpc: None, n_pix: 64, deposition: Deposition::Fast, model: Default::default(),
                };
                text(render_field_map(&s, &req).unwrap())
            })
        })
    };
    let one = maps(1);
    for n in POOLS {
        assert!(maps(n) == one, "{n} threads");
    }
}

/// Both sums need more cells than the test above has before they are cut into several parts.
#[test]
fn the_galaxy_frame_and_bulk_velocity_have_the_same_bits_on_any_number_of_threads() {
    let mut s = GasSnapshot::generate_synthetic_cgm(150_000, 7);
    s.meta.vsys_kms = None;
    let sums = |n: usize| {
        let pool = rayon::ThreadPoolBuilder::new().num_threads(n).build().unwrap();
        pool.install(|| (text(solve_galaxy_frame(&s, &FrameOpts::default())), text(s.bulk_velocity_kms())))
    };
    let one = sums(1);
    for n in POOLS {
        assert_eq!(sums(n), one, "{n} threads");
    }
}

/// The same on a real file: `CGS_THREAD_SNAP=cutout.hdf5 cargo test --release --test thread_count_bits -- --ignored --nocapture`
#[test]
#[ignore = "needs a simulation file"]
fn a_real_file_has_the_same_bits_on_any_number_of_threads() {
    let path = std::env::var("CGS_THREAD_SNAP").expect("CGS_THREAD_SNAP");
    let bad = differing(|| GasSnapshot::load_from_path(&path).unwrap(), 150.0, 512, (8, true));
    assert!(bad.is_empty(), "bits follow the threads: {bad:#?}");
}
