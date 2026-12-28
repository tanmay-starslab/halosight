//! The `cgs-server` binary: help, version and unknown options must not start a server.

use std::io::Read;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

/// Exit code, stdout and stderr. A binary that keeps running is a started server.
fn run(arg: &str) -> (i32, String, String) {
    let mut child = Command::new(env!("CARGO_BIN_EXE_cgs-server"))
        .arg(arg)
        .env("CGS_BIND", "127.0.0.1:0")
        .env("CGS_CACHE_DIR", std::env::temp_dir().join("cgs-server-cli-test"))
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let start = Instant::now();
    let status = loop {
        if let Some(status) = child.try_wait().unwrap() {
            break status;
        }
        if start.elapsed() > Duration::from_secs(20) {
            child.kill().unwrap();
            child.wait().unwrap();
            panic!("cgs-server {arg} started a server");
        }
        std::thread::sleep(Duration::from_millis(20));
    };
    let (mut out, mut err) = (String::new(), String::new());
    child.stdout.unwrap().read_to_string(&mut out).unwrap();
    child.stderr.unwrap().read_to_string(&mut err).unwrap();
    (status.code().unwrap(), out, err)
}

#[test]
fn help_version_and_unknown_options_do_not_start_a_server() {
    for arg in ["--help", "-h"] {
        let (code, out, _) = run(arg);
        assert!(code == 0 && out.contains("CGS_BIND"), "{arg}: {code} {out}");
    }
    for arg in ["--version", "-V"] {
        let (code, out, _) = run(arg);
        assert_eq!((code, out.trim()), (0, concat!("cgs-server ", env!("CARGO_PKG_VERSION"))));
    }
    for arg in ["--port", "serve"] {
        let (code, out, err) = run(arg);
        assert!(code == 2 && out.is_empty() && err.contains(arg), "{arg}: {code} {err}");
    }
}
