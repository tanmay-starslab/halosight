//! Cosmic Gas Studio CLI (`cgs`):
//! - `cgs serve --port 8790 --snapshot <path|demo-cgm>`
//! - `cgs bench --cells 200000 --resolution 128`
//! - `cgs raycast --snapshot <path|demo-cgm> --origin 25,0,-200 --direction 0,0,1 --length 400`

use cgs_core::{
    synthesize_all_16_ions, voxelize_cube, GasSnapshot, RaySpec, SpatialIndex, SynthesisConfig,
    VolumeField, VolumeRequest, ENGINE_VERSION,
};
use cgs_server::{serve, AppState};
use clap::{Parser, Subcommand};
use std::time::Instant;
use tracing_subscriber::EnvFilter;

#[derive(Parser)]
#[command(
    name = "cgs",
    version = ENGINE_VERSION,
    about = "Cosmic Gas Studio — High-Performance Rust Astrophysical Ray-Casting, Voigt & Voxel Engine"
)]
struct Cli {
    #[command(subcommand)]
    command: Commands,
}

#[derive(Subcommand)]
enum Commands {
    /// Start the local / HPC workstation HTTP+WebSocket server.
    Serve {
        #[arg(long, default_value = "127.0.0.1")]
        host: String,
        #[arg(short, long, default_value_t = 8790)]
        port: u16,
        /// Optional snapshot path (.hdf5, .npz, .cgs-snap) or preset (demo-cgm, demo-icm, demo-ism, demo-igm).
        #[arg(short, long)]
        snapshot: Option<String>,
        /// Cell count when loading a synthetic demo preset.
        #[arg(long, default_value_t = 100_000)]
        demo_cells: usize,
        #[arg(long, default_value = "ui/dist")]
        ui_dir: String,
        #[arg(long, default_value = ".cgs-cache")]
        cache_dir: String,
    },
    /// Run performance benchmarks for KD-tree build, native raycast + 16-ion Voigt, and N^3 TEMET voxelization.
    Bench {
        /// Number of unstructured gas cells in synthetic CGM halo.
        #[arg(short, long, default_value_t = 200_000)]
        cells: usize,
        /// Voxel cube resolution N (N^3).
        #[arg(short, long, default_value_t = 128)]
        resolution: usize,
    },
    /// Trace a single 3D sightline and print 16-ion column densities & equivalent widths.
    Raycast {
        #[arg(short, long, default_value = "demo-cgm")]
        snapshot: String,
        #[arg(long, default_value_t = 100_000)]
        demo_cells: usize,
        /// Ray origin x,y,z in kpc.
        #[arg(long, default_value = "25,0,-200")]
        origin: String,
        /// Ray direction dx,dy,dz.
        #[arg(long, default_value = "0,0,1")]
        direction: String,
        /// Ray path length in kpc.
        #[arg(long, default_value_t = 400.0)]
        length: f64,
        /// Optional fixed step size in kpc (omit for exact SALSA Voronoi bisector ray-tracing).
        #[arg(long)]
        step_kpc: Option<f64>,
        /// Resolving power R (e.g. 20000 for COS/FUV, 45000 for HIRES).
        #[arg(short = 'r', long, default_value_t = 20_000.0)]
        resolving_power: f64,
        /// Signal-to-noise ratio per pixel.
        #[arg(long, default_value_t = 30.0)]
        snr: f64,
        /// Run multi-component Voigt fitting.
        #[arg(long, default_value_t = false)]
        fit: bool,
        /// Output full JSON instead of tabular summary.
        #[arg(long, default_value_t = false)]
        json: bool,
    },
}

fn parse_vec3(s: &str) -> Result<[f64; 3], String> {
    let parts: Vec<&str> = s.split(',').collect();
    if parts.len() != 3 {
        return Err(format!("Expected 3 comma-separated floats, got '{s}'"));
    }
    let x = parts[0].trim().parse::<f64>().map_err(|e| e.to_string())?;
    let y = parts[1].trim().parse::<f64>().map_err(|e| e.to_string())?;
    let z = parts[2].trim().parse::<f64>().map_err(|e| e.to_string())?;
    Ok([x, y, z])
}

fn load_snap(target: &str, demo_cells: usize) -> Result<GasSnapshot, Box<dyn std::error::Error>> {
    if let Some(s) = GasSnapshot::load_preset(target, Some(demo_cells)) {
        Ok(s)
    } else {
        Ok(GasSnapshot::load_from_path(target)?)
    }
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let cli = Cli::parse();

    match cli.command {
        Commands::Serve {
            host,
            port,
            snapshot,
            demo_cells,
            ui_dir,
            cache_dir,
        } => {
            tracing_subscriber::fmt()
                .with_env_filter(EnvFilter::from_default_env().add_directive("info".parse()?))
                .init();

            let state = AppState::new(ui_dir, cache_dir);
            if let Some(snap_target) = snapshot {
                let snap = load_snap(&snap_target, demo_cells)?;
                let resp = state.load_snapshot_blocking(snap, snap_target);
                tracing::info!(
                    "Loaded '{}' ({} cells, eEOS cold fraction {:.1}%, KD-tree built in {:.1} ms)",
                    resp.meta.name,
                    resp.meta.num_cells,
                    resp.meta.eeos_cold_fraction * 100.0,
                    resp.kdtree_build_ms
                );
            }
            let bind = format!("{host}:{port}");
            serve(&bind, state).await?;
        }

        Commands::Bench { cells, resolution } => {
            println!("=== Cosmic Gas Studio v{ENGINE_VERSION} Benchmark ===");
            let t0 = Instant::now();
            let mut snap = GasSnapshot::generate_synthetic_cgm(cells, 42);
            let eeos_count = snap.apply_eeos_cold_phase();
            let gen_ms = t0.elapsed().as_secs_f64() * 1000.0;
            println!(
                "Snapshot:   {cells} cells generated + eEOS ({eeos_count} cold cells) in {gen_ms:.2} ms"
            );

            let idx = SpatialIndex::build(&snap);
            println!("KD-Tree:    built in {:.2} ms", idx.build_ms);

            let ray = RaySpec {
                origin_kpc: [25.0, 5.0, -200.0],
                direction: [0.0, 0.0, 1.0],
                length_kpc: 400.0,
                step_kpc: None,
                num_samples: Some(512),
                redshift: Some(0.0),
            };
            let rc = idx.cast_ray(&snap, &ray);
            println!(
                "Raycast:    {:.2} ms ({} Voronoi cells intersected, log10(NH) = {:.2})",
                rc.elapsed_ms,
                rc.samples.len(),
                rc.total_nh_cm2.max(1.0).log10()
            );

            let cfg = SynthesisConfig::default();
            let t_v = Instant::now();
            let spectra = synthesize_all_16_ions(&rc.samples, &cfg);
            let voigt_ms = t_v.elapsed().as_secs_f64() * 1000.0;
            println!(
                "16-Ion FP64 Voigt + LSF + Noise: {:.2} ms ({} ions x {} px)",
                voigt_ms,
                spectra.len(),
                cfg.num_pixels
            );

            for field in [VolumeField::NH, VolumeField::Pth, VolumeField::K, VolumeField::Tcool] {
                let vreq = VolumeRequest {
                    center_kpc: [0.0, 0.0, 0.0],
                    half_width_kpc: 180.0,
                    resolution,
                    field,
                    redshift: Some(0.0),
                };
                let cube = voxelize_cube(&snap, &idx, &vreq);
                println!(
                    "Voxelize {resolution}^3 [{:?}]: {:.2} ms ({} active cells, range [{:.2}, {:.2}] {})",
                    field, cube.elapsed_ms, cube.active_cells_used, cube.min_val, cube.max_val, cube.units
                );
            }
        }

        Commands::Raycast {
            snapshot,
            demo_cells,
            origin,
            direction,
            length,
            step_kpc,
            resolving_power,
            snr,
            fit,
            json,
        } => {
            let origin_kpc = parse_vec3(&origin)?;
            let dir = parse_vec3(&direction)?;
            let snap = load_snap(&snapshot, demo_cells)?;
            let idx = SpatialIndex::build(&snap);
            let ray = RaySpec {
                origin_kpc,
                direction: dir,
                length_kpc: length,
                step_kpc,
                num_samples: Some(512),
                redshift: Some(snap.meta.redshift),
            };
            let rc = idx.cast_ray(&snap, &ray);
            let total_dl_kpc: f64 = rc.samples.iter().map(|s| s.dl_kpc).sum();
            let cfg = SynthesisConfig {
                resolving_power: Some(resolving_power),
                snr: Some(snr),
                run_voigt_fit: fit,
                ..SynthesisConfig::default()
            };
            let spectra = synthesize_all_16_ions(&rc.samples, &cfg);

            if json {
                println!(
                    "{}",
                    serde_json::to_string_pretty(&serde_json::json!({
                        "raycast_ms": rc.elapsed_ms,
                        "kdtree_build_ms": idx.build_ms,
                        "num_cells": snap.len(),
                        "num_segments": rc.samples.len(),
                        "total_dl_kpc": total_dl_kpc,
                        "total_nh_cm2": rc.total_nh_cm2,
                        "column_densities_cm2": rc.column_densities_cm2,
                        "spectra": spectra
                    }))?
                );
            } else {
                println!(
                    "Snapshot: {} | Raycast: {:.2} ms | Cells: {} | log10(N_H) = {:.2}",
                    snap.meta.name,
                    rc.elapsed_ms,
                    rc.samples.len(),
                    rc.total_nh_cm2.max(1.0).log10()
                );
                println!(
                    "{:<12} {:>10} {:>10} {:>10} {:>10} {:>8}",
                    "Ion", "log10(N)", "EW [mA]", "v_cen", "dv90", "FitComp"
                );
                for sp in &spectra {
                    let n_fit = sp
                        .voigt_fit
                        .as_ref()
                        .map(|f| f.components.len())
                        .unwrap_or(0);
                    println!(
                        "{:<12} {:>10.2} {:>10.1} {:>10.1} {:>10.1} {:>8}",
                        sp.label,
                        sp.log10_n_cm2,
                        sp.ew_angstrom * 1000.0,
                        sp.v_centroid_kms,
                        sp.dv90_kms,
                        n_fit
                    );
                }
            }
        }
    }

    Ok(())
}
