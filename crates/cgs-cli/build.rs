//! Embeds the git commit of the build as `CGS_BUILD_GIT_SHA` so survey provenance can name the exact code.
//! A tree with uncommitted tracked changes gets a `-dirty` suffix. Set `CGS_GIT_SHA` to override (for builds from a source archive); otherwise `unknown` outside a checkout.
fn main() {
    println!("cargo:rerun-if-env-changed=CGS_GIT_SHA");
    println!("cargo:rerun-if-changed=../../.git/HEAD");
    let sha = std::env::var("CGS_GIT_SHA")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .or_else(|| {
            std::process::Command::new("git")
                .args(["rev-parse", "HEAD"])
                .output()
                .ok()
                .filter(|o| o.status.success())
                .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
                .map(|sha| {
                    // A build from uncommitted changes must not claim to be the clean commit.
                    let dirty = std::process::Command::new("git")
                        .args(["status", "--porcelain", "--untracked-files=no"])
                        .output()
                        .is_ok_and(|o| o.status.success() && !o.stdout.is_empty());
                    if dirty {
                        format!("{sha}-dirty")
                    } else {
                        sha
                    }
                })
        })
        .unwrap_or_else(|| "unknown".to_string());
    println!("cargo:rustc-env=CGS_BUILD_GIT_SHA={sha}");
}
