//! How far the products that still use a cell-radius kernel at `X_H = 0.76` (3D cubes, spectral
//! cubes, X-ray and SZ maps, VO images, quick FITS projection) are from the rule of the 2D maps.
//!
//! `cargo run --release -p cgs-core --example old_kernel_rule_check -- <gas.cgs1> <none | gizmo> <out.json>`
//!
//! The product code runs unchanged, on the cells as stored and on cells whose mass and `hsml` are
//! set so that the old rule returns the volume and support radius of the map rule: `V` goes as
//! `m X_H`, and a stored `hsml` above the old radius is used as it is. The kernel shape stays the
//! product's own cubic spline, the shape GIZMO records. X-ray and SZ maps, VO images and the FITS
//! projection take at least three cell radii, which this cannot make smaller; the products that
//! have a 2D map of the same quantity are compared with that map as well ("2D map").

use cgs_core::fits_export::{project_snapshot_2d_fits_field, Fits2DField, FitsProjectionAxis};
use cgs_core::kernel_ray::GasKernel;
use cgs_core::maps::{render_field_map, MapField, MapMethod, MapRequest, MapWeight};
use cgs_core::ppv::{render_ppv_cube, PpvRequest};
use cgs_core::projections::{project_multi_messenger_maps, ProjectionCamera, ProjectionConfig, ProjectionMapKind};
use cgs_core::sph_deposit::Deposition;
use cgs_core::volume::{voxelize_cube_raw, VolumeField, VolumeRequest};
use cgs_core::{GasSnapshot, SpatialIndex};
use serde_json::{json, Value};

const N: usize = 128;

fn with_map_rule(old: &GasSnapshot, volume: bool, radius: bool) -> GasSnapshot {
    let mut s = old.clone();
    for i in 0..s.len() {
        let kernel = old.meta.gas_kernel.as_ref().and_then(|g| g.radius_and_volume(old, i));
        let (v_old, _) = cgs_core::volume::cell_volume_and_h_kpc_pub(old.mass_msun[i], old.nh_cm3[i], old.hsml_kpc[i]);
        let v_new = kernel.map_or(v_old * old.cell_x_h(i) / 0.76, |(_, v)| v);
        if volume {
            s.mass_msun[i] = (old.mass_msun[i] as f64 * v_new / v_old) as f32;
        }
        if let (true, Some((h, _))) = (radius, kernel) {
            s.hsml_kpc[i] = h as f32;
        }
    }
    s
}

/// One projected image per product, on the same field of view.
fn images(s: &GasSnapshot, half: f64) -> Result<Vec<(&'static str, Vec<f64>)>, String> {
    let c = s.effective_center_kpc();
    let camera = ProjectionCamera::from_view_name(s, "xy");
    let cube = voxelize_cube_raw(
        s,
        &SpatialIndex::build(s),
        &VolumeRequest { center_kpc: c, half_width_kpc: half, resolution: N, field: VolumeField::NH, redshift: None, model: Default::default() },
    );
    // The cube holds log10 n_H; its column is the sum along z.
    let mut column = vec![0.0; N * N];
    for (k, v) in cube.data.iter().enumerate().filter(|(_, v)| v.is_finite()) {
        column[k % (N * N)] += 10f64.powf(*v as f64);
    }
    let ppv = render_ppv_cube(
        s,
        &PpvRequest { line: "Ha_6563".into(), camera, half_extent_kpc: half, depth_kpc: None, n_pix: N, n_chan: 101, dv_kms: Some(20.0), instrument: None },
    )?;
    let mut moment0 = vec![0.0; N * N];
    for (k, v) in ppv.data.iter().enumerate() {
        moment0[k % (N * N)] += v;
    }
    let maps = project_multi_messenger_maps(
        s,
        &ProjectionConfig {
            maps: vec![ProjectionMapKind::XraySoftSb, ProjectionMapKind::ComptonY],
            size: N,
            half_extent_kpc: half,
            camera,
            ionization_model: Default::default(),
        },
    );
    let f64s = |v: &[f32]| v.iter().map(|x| *x as f64).collect::<Vec<_>>();
    let fits = project_snapshot_2d_fits_field(s, Fits2DField::NH, FitsProjectionAxis::Z, N, N, half, c, s.meta.redshift);
    Ok(vec![
        ("3D cube, n_H summed along z", column),
        ("spectral cube, H alpha moment 0", moment0),
        ("soft X-ray map", f64s(&maps.maps[0].values)),
        ("Compton y map", f64s(&maps.maps[1].values)),
        ("quick FITS projection, N_H", f64s(&fits)),
    ])
}

/// The default 2D map of `field` on the field of view of [`images`], in linear units.
fn map_2d(s: &GasSnapshot, field: &str, half: f64, depth_kpc: Option<f64>) -> Result<Vec<f64>, String> {
    let m = render_field_map(
        s,
        &MapRequest {
            field: MapField::from_name(field).ok_or("field")?,
            weight: MapWeight::Mass,
            method: MapMethod::Column,
            camera: ProjectionCamera::from_view_name(s, "xy"),
            half_extent_kpc: half,
            box_rvir: None,
            depth_kpc,
            n_pix: N,
            deposition: Deposition::Fast,
            model: Default::default(),
        },
    )?;
    Ok(m.values.iter().map(|v| if m.log { 10f64.powf(*v as f64) } else { *v as f64 }).collect())
}

fn compare(old: &[f64], new: &[f64]) -> Value {
    let mut d: Vec<f64> = old.iter().zip(new).filter(|(o, n)| **o > 0.0 && **n > 0.0).map(|(o, n)| (n / o).log10().abs()).collect();
    d.sort_by(f64::total_cmp);
    let q = |p: f64| d.get((p * (d.len().max(1) - 1) as f64).round() as usize).map(|v| (v * 1e4).round() / 1e4);
    let total = |v: &[f64]| v.iter().filter(|x| x.is_finite()).sum::<f64>();
    json!({ "abs_change_dex": { "median": q(0.5), "p99": q(0.99), "max": q(1.0) }, "total_ratio": total(new) / total(old), "pixels": d.len() })
}

fn main() -> Result<(), String> {
    let a: Vec<String> = std::env::args().collect();
    let [_, path, kernel, out] = a.as_slice() else {
        return Err("usage: old_kernel_rule_check <gas.cgs1> <none | gizmo> <out.json>".into());
    };
    let mut s = GasSnapshot::load_cgs1_file(std::path::Path::new(path)).map_err(|e| e.to_string())?;
    if kernel == "gizmo" {
        // The record of cgm-fire-2 in data/dataset_registry.json.
        let g = json!({ "code": "GIZMO MFM", "kernel": "cubic_spline", "radius": "from_volume", "neighbour_number": 32.0, "source": "data/dataset_registry.json" });
        s.meta.gas_kernel = Some(serde_json::from_value::<GasKernel>(g).map_err(|e| e.to_string())?);
    }
    let half = s.meta.rvir_kpc;
    let n = s.len();
    let mut xh: Vec<f64> = (0..n).map(|i| s.cell_x_h(i)).collect();
    xh.sort_by(f64::total_cmp);
    let stored = images(&s, half)?;
    let mut products = serde_json::Map::new();
    for (label, volume, radius) in [("both", true, true), ("volume only", true, false), ("radius only", false, true)] {
        for ((name, old), (_, new)) in stored.iter().zip(images(&with_map_rule(&s, volume, radius), half)?) {
            products.entry(*name).or_insert(json!({}))[label] = compare(old, &new);
        }
    }
    let voxel_cm = 2.0 * half / N as f64 * 3.0856775814913673e21;
    for (name, field, depth, unit) in [
        ("3D cube, n_H summed along z", "nH", Some(2.0 * half), voxel_cm),
        ("soft X-ray map", "xray_soft", None, 1.0),
        ("Compton y map", "compton_y", None, 1.0),
        ("quick FITS projection, N_H", "nH", None, 1.0),
    ] {
        let old: Vec<f64> = stored.iter().find(|p| p.0 == name).unwrap().1.iter().map(|v| v * unit).collect();
        products[name]["2D map"] = compare(&old, &map_2d(&s, field, half, depth)?);
    }
    let r = json!({
        "cells": n, "half_extent_kpc": half, "pixels_per_side": N, "kernel_record": s.meta.gas_kernel,
        "x_h_p1_p50_p99": [xh[n / 100], xh[n / 2], xh[n * 99 / 100]], "products": products,
    });
    std::fs::write(out, serde_json::to_string_pretty(&r).map_err(|e| e.to_string())? + "\n").map_err(|e| e.to_string())?;
    println!("{r}");
    Ok(())
}
