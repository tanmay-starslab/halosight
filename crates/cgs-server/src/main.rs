use cgs_core::GasSnapshot;
use cgs_server::{default_cache_dir, serve, AppState};
use tracing_subscriber::EnvFilter;

const HELP: &str = "\
HaloSight server. It takes no arguments. Settings are environment variables:

  CGS_BIND         address and port (default 127.0.0.1:8790)
  CGS_SNAPSHOT     file or demo to open at start (demo-cgm, demo-icm, demo-ism, demo-igm)
  CGS_UI_DIR       folder of the built page (default ui/dist)
  CGS_PORTALS_DIR  folder of the offline portals (default portals)
  CGS_DOCS_DIR     folder of the documentation
  CGS_CACHE_DIR    cache folder
  CGS_AUTH_TOKEN   token that every request must carry
  RUST_LOG         log level (default info)

Options:
  -h, --help     print this help
  -V, --version  print the version

\"cgs serve\" starts the same server with command line options.
";

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    if let Some(arg) = std::env::args_os().nth(1) {
        match arg.to_str() {
            Some("-h" | "--help") => print!("{HELP}"),
            Some("-V" | "--version") => println!("cgs-server {}", env!("CARGO_PKG_VERSION")),
            _ => {
                eprintln!("error: unknown argument {arg:?}\n\n{HELP}");
                std::process::exit(2);
            }
        }
        return Ok(());
    }

    let env_filter =
        EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info"));
    tracing_subscriber::fmt().with_env_filter(env_filter).init();

    let bind = std::env::var("CGS_BIND").unwrap_or_else(|_| "127.0.0.1:8790".into());
    let ui_dir = std::env::var("CGS_UI_DIR").unwrap_or_else(|_| "ui/dist".into());
    let portals_dir = std::env::var("CGS_PORTALS_DIR").unwrap_or_else(|_| "portals".into());
    let docs_dir = std::env::var("CGS_DOCS_DIR").ok();
    let cache_dir = std::env::var("CGS_CACHE_DIR")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|_| default_cache_dir());

    let mut state = AppState::new(ui_dir, cache_dir).with_portals_dir(portals_dir);
    if let Some(dir) = docs_dir {
        state = state.with_docs_dir(dir);
    }

    if let Ok(snap_path) = std::env::var("CGS_SNAPSHOT") {
        let snap = GasSnapshot::load_preset(&snap_path, None)
            .map(Ok)
            .unwrap_or_else(|| GasSnapshot::load_from_path(&snap_path))?;
        state.load_snapshot_blocking(snap, snap_path);
    }

    serve(&bind, state).await?;
    Ok(())
}
