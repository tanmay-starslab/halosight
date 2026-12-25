//! Write a bricked real-cell pack from a CGS1 gas file:
//! `cargo run --release -p cgs-core --example brick_pack -- gas.cgs1 out_dir [cells_per_brick]`
fn main() -> Result<(), String> {
    let a: Vec<String> = std::env::args().collect();
    if a.len() < 3 {
        return Err("usage: brick_pack <gas.cgs1> <out_dir> [cells_per_brick]".into());
    }
    let n = a.get(3).map_or(Ok(cgs_core::bricked::DEFAULT_BRICK_CELLS), |v| v.parse().map_err(|e| format!("{e}")))?;
    let snap = cgs_core::GasSnapshot::load_cgs1_file_as_stored(std::path::Path::new(&a[1])).map_err(|e| e.to_string())?;
    let m = cgs_core::bricked::write_pack(&snap, std::path::Path::new(&a[2]), n)?;
    println!("{} cells, {} bricks, columns {:?}", m.n_cells, m.brick_max_size_kpc.len(), m.columns);
    Ok(())
}
