//! Exact vs Fast column-density map benchmark on a CGS1 bundle.
//! usage: exact_bench <bundle.cgs1> <half_extent_kpc> <n_pix,...> [exact|fast|both] [dump_dir]
//! Thread count: RAYON_NUM_THREADS. With `dump_dir`, the log10 map of each run is written as raw f32.
use cgs_core::maps::*;
use cgs_core::projections::ProjectionCamera;
use cgs_core::snapshot::GasSnapshot;
use cgs_core::sph_deposit::{Deposition, SphKernel};
use cgs_core::volume::VolumeField;
use std::time::Instant;

fn main() {
    let a: Vec<String> = std::env::args().collect();
    let snap = GasSnapshot::load_cgs1_file(std::path::Path::new(&a[1])).unwrap();
    let half: f64 = a[2].parse().unwrap();
    let which = a.get(4).map_or("both", String::as_str);
    println!("threads {} cells {} half {half} kpc", rayon::current_num_threads(), snap.x_kpc.len());
    for n in a[3].split(',').map(|s| s.parse::<usize>().unwrap()) {
        for (name, dep) in [("fast", Deposition::Fast), ("exact", Deposition::Exact(SphKernel::CubicSpline))] {
            if which != "both" && which != name {
                continue;
            }
            let req = MapRequest {
                field: MapField::Cell(VolumeField::NH),
                weight: MapWeight::Mass,
                method: MapMethod::Column,
                camera: ProjectionCamera { right: [1., 0., 0.], up: [0., 1., 0.], los: [0., 0., 1.], view_label: "face" },
                half_extent_kpc: half,
                box_rvir: None,
                depth_kpc: None,
                n_pix: n,
                deposition: dep,
                model: Default::default(),
            };
            let opts = MapOpts { max_pix: 16384, ..Default::default() };
            let t = Instant::now();
            match render_field_map_opts(&snap, &req, &opts) {
                Ok(m) => {
                    let area = (m.pixel_scale_kpc * 3.0856775814913673e21).powi(2);
                    let total: f64 = m.values.iter().filter(|v| v.is_finite()).map(|&v| 10f64.powf(v as f64) * area).sum();
                    println!("n {n} {name}: {:.2}s cells_used {} coarse {} capped {} total_H {total:.9e}", t.elapsed().as_secs_f64(), m.cells_used, m.coarse_cells, m.support_capped_cells);
                    if let Some(d) = a.get(5) {
                        let bytes: Vec<u8> = m.values.iter().flat_map(|v| v.to_le_bytes()).collect();
                        std::fs::write(format!("{d}/{name}_{n}.f32"), bytes).unwrap();
                    }
                }
                Err(e) => println!("n {n} {name}: ERR {e}"),
            }
        }
    }
}
