// Record the git commit the binary was built from, for the provenance manifest of `cgs survey run`.
// A working tree with uncommitted changes gets a `-dirty` suffix so a development build is not
// mistaken for the commit it started from.
use std::process::Command;

fn git(args: &[&str]) -> Option<String> {
    let out = Command::new("git").args(args).output().ok()?;
    out.status
        .success()
        .then(|| String::from_utf8_lossy(&out.stdout).trim().to_string())
}

fn main() {
    let commit = std::env::var("CGS_GIT_COMMIT")
        .ok()
        .filter(|s| !s.is_empty())
        .or_else(|| {
            let head = git(&["rev-parse", "HEAD"]).filter(|c| !c.is_empty())?;
            let dirty = git(&["status", "--porcelain", "--untracked-files=no"])
                .is_some_and(|s| !s.is_empty());
            Some(if dirty { format!("{head}-dirty") } else { head })
        });
    if let Some(c) = commit {
        println!("cargo:rustc-env=CGS_GIT_COMMIT={c}");
    }
    println!("cargo:rerun-if-env-changed=CGS_GIT_COMMIT");
    println!("cargo:rerun-if-changed=../../.git/HEAD");
    println!("cargo:rerun-if-changed=../../.git/index");
}
