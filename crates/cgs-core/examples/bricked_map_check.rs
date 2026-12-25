//! Check bricked maps on a real object and print the read-efficiency table:
//! `bricked_map_check <gas.cgs1> <pack_dir> [n_pix]`. Writes the pack when `<pack_dir>` has none.
//! For each view the map from the footprint bricks is compared with the map from every cell of the
//! pack (pack order) and with the CGS1 as read (file order), and the share of the pack read is shown.
use cgs_core::bricked::{write_pack, BrickedPack, DATA_FILE, DEFAULT_BRICK_CELLS, INDEX_FILE, META_FILE};
use cgs_core::bricked_map::MapFootprint;
use cgs_core::maps::*;
use cgs_core::projections::ProjectionCamera;
use cgs_core::sph_deposit::Deposition;
use std::collections::BTreeMap;
use std::path::Path;
use std::sync::Arc;
use std::time::Instant;

fn main() -> Result<(), String> {
    let a: Vec<String> = std::env::args().collect();
    if a.len() < 3 {
        return Err("usage: bricked_map_check <gas.cgs1> <pack_dir> [n_pix]".into());
    }
    let n_pix: usize = a.get(3).map_or(Ok(512), |v| v.parse().map_err(|e| format!("{e}")))?;
    let dir = Path::new(&a[2]);
    let t = Instant::now();
    let file = cgs_core::GasSnapshot::load_cgs1_file(Path::new(&a[1])).map_err(|e| e.to_string())?;
    println!("read {} cells in {:.1?}", file.len(), t.elapsed());
    if !dir.join(META_FILE).exists() {
        let t = Instant::now();
        let stored = cgs_core::GasSnapshot::load_cgs1_file_as_stored(Path::new(&a[1])).map_err(|e| e.to_string())?;
        let m = write_pack(&stored, dir, DEFAULT_BRICK_CELLS)?;
        println!("wrote pack: {} bricks of {} cells in {:.1?}", m.brick_max_size_kpc.len(), m.brick_cells, t.elapsed());
    }
    let pack = BrickedPack::parse(&std::fs::read(dir.join(META_FILE)).map_err(|e| e.to_string())?, &std::fs::read(dir.join(INDEX_FILE)).map_err(|e| e.to_string())?)?;
    let data = std::fs::File::open(dir.join(DATA_FILE)).map_err(|e| e.to_string())?;
    let read = |ids: &[usize]| -> Result<cgs_core::bricked::Fetched, String> {
        use std::io::{Read, Seek, SeekFrom};
        ids.iter()
            .map(|&i| {
                let (s, e) = pack.span(i);
                let mut b = vec![0u8; (e - s) as usize];
                let mut f = &data;
                f.seek(SeekFrom::Start(s)).and_then(|_| f.read_exact(&mut b)).map_err(|e| e.to_string())?;
                Ok((i, Arc::new(b)))
            })
            .collect()
    };
    let all_ids: Vec<usize> = (0..pack.dir.bricks.len()).collect();
    let all: BTreeMap<usize, Arc<Vec<u8>>> = read(&all_ids)?.into_iter().collect();
    let packed_all = pack.assemble_map(&all)?;
    let pack_bytes = pack.meta.n_cells * pack.meta.record_bytes as u64;
    println!("pack: {} cells, {} bricks, {:.1} MiB, rvir {:.1} kpc", pack.meta.n_cells, all_ids.len(), pack_bytes as f64 / 1048576.0, pack.meta.snapshot.rvir_kpc);
    println!("{:>8} {:>9} {:>6} {:>16} {:>12} {:>9} {:>10} {:>10} {:>9} {:>9}", "half_kpc", "depth_kpc", "field", "bricks", "MiB read", "share", "read_ms", "render_ms", "px!=pack", "px!=file");
    let cam = ProjectionCamera::from_view_name(&file, "face");
    let rvir = pack.meta.snapshot.rvir_kpc.max(1.0);
    for (half, depth) in [(rvir * 0.05, Some(rvir * 0.1)), (rvir * 0.1, Some(rvir * 0.2)), (rvir * 0.25, Some(rvir * 0.5)), (rvir * 0.5, Some(rvir)), (rvir * 0.5, None), (rvir, None), (400.0, None)] {
        for (fname, method) in [("nH", MapMethod::Column), ("T", MapMethod::Weighted)] {
            let req = MapRequest {
                field: MapField::from_name(fname).ok_or("field")?,
                weight: MapWeight::Mass,
                method,
                camera: cam,
                half_extent_kpc: half,
                box_rvir: None,
                depth_kpc: depth,
                n_pix,
                deposition: Deposition::Fast,
                model: Default::default(),
            };
            let opts = MapOpts { max_pix: 8192, center_kpc: Some([0.0; 3]), ..Default::default() };
            let fp = MapFootprint {
                center_kpc: [0.0; 3],
                shift_kpc: [0.0; 3],
                right: cam.right,
                up: cam.up,
                los: cam.los,
                half_x_kpc: half,
                half_y_kpc: half,
                half_depth_kpc: depth.map_or(f64::INFINITY, |d| 0.5 * d),
                pix_kpc: 2.0 * half / n_pix as f64,
                hsml_fac: 1.0,
                support: Default::default(),
                sky: false,
                voronoi_slice: false,
            };
            let t = Instant::now();
            let mut fetch = |ids: &[usize]| read(ids);
            let got = pack.resolve_map(&fp, u64::MAX, &mut fetch).map_err(|e| e.to_string())?;
            let read_ms = t.elapsed().as_secs_f64() * 1e3;
            let t = Instant::now();
            let m_brick = render_field_map_opts(&got.snapshot, &req, &opts)?;
            let render_ms = t.elapsed().as_secs_f64() * 1e3;
            let m_pack = render_field_map_opts(&packed_all, &req, &opts)?;
            let m_file = render_field_map_opts(&file, &req, &opts)?;
            let diff = |x: &FieldMap, y: &FieldMap| {
                x.values.iter().zip(&y.values).filter(|(p, q)| !(p.to_bits() == q.to_bits() || (*p - *q).abs() <= 2e-5 * p.abs().max(q.abs()))).count()
            };
            println!(
                "{:>8.1} {:>9} {:>6} {:>7}/{:<8} {:>12.1} {:>8.1}% {:>10.0} {:>10.0} {:>9} {:>9}",
                half,
                depth.map_or("all".to_string(), |d| format!("{d:.0}")),
                fname,
                got.bricks_used,
                got.bricks_total,
                got.bytes as f64 / 1048576.0,
                100.0 * got.bytes as f64 / pack_bytes as f64,
                read_ms,
                render_ms,
                diff(&m_brick, &m_pack),
                diff(&m_brick, &m_file)
            );
        }
    }
    Ok(())
}
