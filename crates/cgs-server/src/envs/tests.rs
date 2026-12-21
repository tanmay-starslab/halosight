use super::*;

const MINI_LOCK: &str = r#"version = 1
requires-python = "==3.12.*"

[[package]]
name = "halosight-env-mini"
version = "0"
source = { virtual = "." }
dependencies = [
    { name = "numpy" },
]

[[package]]
name = "numpy"
version = "2.0.0"
source = { registry = "https://pypi.org/simple" }
sdist = { url = "https://files.pythonhosted.org/numpy-2.0.0.tar.gz", hash = "sha256:aa", size = 900 }
wheels = [
    { url = "https://files.pythonhosted.org/numpy-2.0.0-cp312-cp312-manylinux_2_17_x86_64.manylinux2014_x86_64.whl", hash = "sha256:bb", size = 100 },
    { url = "https://files.pythonhosted.org/numpy-2.0.0-cp312-cp312-manylinux_2_17_aarch64.whl", hash = "sha256:cc", size = 110 },
    { url = "https://files.pythonhosted.org/numpy-2.0.0-cp312-cp312-macosx_11_0_arm64.whl", hash = "sha256:dd", size = 120 },
    { url = "https://files.pythonhosted.org/numpy-2.0.0-cp312-cp312-macosx_10_13_x86_64.whl", hash = "sha256:de", size = 125 },
    { url = "https://files.pythonhosted.org/numpy-2.0.0-cp312-cp312-win_amd64.whl", hash = "sha256:ee", size = 130 },
    { url = "https://files.pythonhosted.org/numpy-2.0.0-cp313-cp313-manylinux_2_17_x86_64.whl", hash = "sha256:ff", size = 999 },
]

[[package]]
name = "pyigm"
version = "0.1.dev0"
source = { git = "https://github.com/pyigm/pyigm?rev=fef4#fef47716146bdafbf073c43603a5e24511ff3e38" }

[[package]]
name = "six"
version = "1.17.0"
source = { registry = "https://pypi.org/simple" }
sdist = { url = "https://files.pythonhosted.org/six-1.17.0.tar.gz", hash = "sha256:11", size = 40 }
wheels = [
    { url = "https://files.pythonhosted.org/six-1.17.0-py2.py3-none-any.whl", hash = "sha256:22", size = 11 },
]
"#;

const MINI_PYPROJECT: &str = r#"[project]
name = "halosight-env-mini"
version = "0"
description = "Test group"
requires-python = "==3.12.*"
dependencies = [
    "numpy",
    "pyigm @ git+https://github.com/pyigm/pyigm@fef47716146bdafbf073c43603a5e24511ff3e38",
]

[tool.halosight]
selftest-imports = ["numpy"]
"#;

fn mini() -> GroupSpec {
    GroupSpec::new("mini", MINI_PYPROJECT, MINI_LOCK)
}

#[test]
fn lock_hash_is_stable_and_ignores_crlf() {
    assert_eq!(lock_hash(""), "cbf29ce484222325");
    assert_eq!(lock_hash("a\nb\n"), lock_hash("a\r\nb\r\n"));
    assert_ne!(lock_hash("a"), lock_hash("b"));
    assert!(is_env_dir_name(&format!(
        "{}-{}",
        lock_hash("x"),
        lock_hash("y")
    )));
}

#[test]
fn lock_parser_skips_the_project_flags_git_and_bounds_download_by_host_wheel() {
    let pkgs = parse_lock(MINI_LOCK);
    let names: Vec<&str> = pkgs.iter().map(|p| p.name.as_str()).collect();
    assert_eq!(names, ["numpy", "pyigm", "six"]);
    let numpy = &pkgs[0];
    assert_eq!(numpy.version, "2.0.0");
    assert!(!numpy.git);
    // Only the cp312 wheel for this host counts (never the cp313 999-byte one).
    let expected = match (std::env::consts::OS, std::env::consts::ARCH) {
        ("linux", "x86_64") => 100,
        ("linux", "aarch64") => 110,
        ("macos", "aarch64") => 120,
        ("macos", "x86_64") => 125,
        ("windows", _) => 130,
        _ => numpy.download_bytes,
    };
    assert_eq!(numpy.download_bytes, expected);
    assert!(pkgs[1].git);
    assert_eq!(pkgs[1].download_bytes, 0);
    assert_eq!(pkgs[2].download_bytes, 11);
}

#[test]
fn lock_changes_lists_only_moved_packages() {
    let newer = MINI_LOCK
        .replace("version = \"2.0.0\"", "version = \"2.1.0\"")
        .replace(
            "[[package]]\nname = \"six\"",
            "[[package]]\nname = \"astropy\"\nversion = \"7.0\"\n\n[[package]]\nname = \"six\"",
        );
    let ch = lock_changes(MINI_LOCK, &newer);
    assert_eq!(
        ch,
        vec![
            ("astropy".to_string(), None, Some("7.0".to_string())),
            (
                "numpy".to_string(),
                Some("2.0.0".to_string()),
                Some("2.1.0".to_string())
            ),
        ]
    );
    assert!(lock_changes(MINI_LOCK, MINI_LOCK).is_empty());
}

#[test]
fn bundled_groups_are_complete_pinned_and_self_testable() {
    let groups = bundled_groups();
    let ids: Vec<&str> = groups.iter().map(|g| g.id.as_str()).collect();
    assert_eq!(ids, ["cgm", "sed", "dyn", "jax", "ppxf", "radex", "cigale"]);
    for g in &groups {
        assert!(
            g.pyproject.contains("requires-python = \"==3.12.*\""),
            "{} must pin Python 3.12",
            g.id
        );
        assert!(
            g.pyproject.contains("selftest-imports = ["),
            "{} has no self-test imports",
            g.id
        );
        assert!(!g.description().is_empty(), "{} has no description", g.id);
        assert!(
            g.lock.contains("requires-python = \"==3.12.*\""),
            "{} lock is stale",
            g.id
        );
        let locked: Vec<String> = parse_lock(&g.lock)
            .iter()
            .map(|p| normalize_name(&p.name))
            .collect();
        let deps = g.direct_deps();
        let min_deps = if matches!(g.id.as_str(), "ppxf" | "cigale") {
            1
        } else {
            5
        };
        assert!(deps.len() >= min_deps, "{}: {deps:?}", g.id);
        for d in &deps {
            assert!(
                locked.contains(d),
                "{}: member {d} missing from uv.lock (relock)",
                g.id
            );
        }
        // Git sources cannot be hashed, so they must be pinned to a full commit SHA.
        for line in g.pyproject.lines().filter(|l| l.contains("git+")) {
            let rev = line
                .rsplit('@')
                .next()
                .unwrap_or("")
                .trim_end_matches(['"', ',']);
            assert!(
                rev.len() == 40 && rev.chars().all(|c| c.is_ascii_hexdigit()),
                "{}: unpinned {line}",
                g.id
            );
        }
        // Every registry file in the lock carries a sha256.
        for line in g
            .lock
            .lines()
            .filter(|l| l.contains("url = \"https://files.pythonhosted.org"))
        {
            assert!(
                line.contains("hash = \"sha256:"),
                "{}: unhashed {line}",
                g.id
            );
        }
    }
}

#[test]
fn every_self_test_import_maps_to_its_own_group() {
    let groups = bundled_groups();
    for g in &groups {
        let line = g
            .pyproject
            .lines()
            .find(|l| l.starts_with("selftest-imports"))
            .unwrap();
        for m in line.split('"').skip(1).step_by(2) {
            assert_eq!(group_for_toolkit(m), Some(g.id.as_str()), "{m}");
        }
    }
    for (k, grp) in TOOLKIT_GROUPS {
        assert_eq!(k.to_ascii_lowercase(), *k);
        assert!(
            groups.iter().any(|g| g.id == *grp),
            "{k}: unknown group {grp}"
        );
    }
    assert_eq!(group_for_toolkit("linetools.lists.linelist"), Some("cgm"));
    assert_eq!(group_for_toolkit(" VoigtFit "), Some("cgm"));
    assert_eq!(group_for_toolkit("prospector"), Some("sed"));
    assert_eq!(group_for_toolkit("cigale"), Some("cigale"));
    assert_eq!(group_for_toolkit("pcigale"), Some("cigale"));
    assert_eq!(group_for_toolkit("galfit"), Some("sed"));
    assert_eq!(group_for_toolkit("statmorph"), Some("sed"));
    assert_eq!(group_for_toolkit("gizmo-fire"), Some("cgm"));
    assert_eq!(group_for_toolkit("gizmo_analysis"), Some("cgm"));
    assert_eq!(group_for_toolkit("halo_analysis"), Some("cgm"));
    assert_eq!(group_for_toolkit("firestudio"), Some("cgm"));
    assert_eq!(group_for_toolkit("fire_studio"), Some("cgm"));
    assert_eq!(group_for_toolkit("swift"), Some("cgm"));
    assert_eq!(group_for_toolkit("swiftsimio"), Some("cgm"));
    assert_eq!(group_for_toolkit("ramses"), Some("cgm"));
    assert_eq!(group_for_toolkit("pymses"), Some("cgm"));
    assert_eq!(group_for_toolkit("osyris"), Some("cgm"));
    assert_eq!(group_for_toolkit("yt"), Some("cgm"));
    for none in ["agama", "auto", "cloudy", "", "../cgm"] {
        assert_eq!(group_for_toolkit(none), None, "{none}");
    }
}

#[test]
fn a_toolkit_runs_in_its_group_env_only_once_installed() {
    if std::env::var_os("CGS_PYTHON").is_some() {
        return; // the override wins for every group by design
    }
    let root = std::env::temp_dir().join(format!("envs-toolkit-py-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    let m = EnvsManager::new(Some(root.clone()), Vec::new());
    let py = |id: &str| m.managed_python_for_toolkit(id);
    assert_eq!(py("linetools"), None, "not installed");
    let name = format!("{}-{}", lock_hash("a"), lock_hash("b"));
    let group_dir = root.join("envs").join("cgm");
    let env = group_dir.join(&name);
    std::fs::create_dir_all(venv_python(&env).parent().unwrap()).unwrap();
    std::fs::write(group_dir.join("current"), &name).unwrap();
    assert_eq!(py("linetools"), None, "no interpreter yet");
    std::fs::write(venv_python(&env), "").unwrap();
    assert_eq!(py("linetools.lists"), Some(("cgm", venv_python(&env))));
    assert_eq!(py("galpy"), None, "other groups stay absent");
    assert_eq!(py("agama"), None, "no group");
    let fallback = || "fallback-python".to_string();
    let managed = (
        venv_python(&env).to_string_lossy().into_owned(),
        Some("cgm"),
    );
    assert_eq!(m.toolkit_python("VoigtFit", fallback), managed);
    assert_eq!(m.toolkit_python("swift", fallback), managed);
    assert_eq!(m.toolkit_python("swiftsimio", fallback), managed);
    assert_eq!(
        m.toolkit_python("galpy", fallback),
        ("fallback-python".into(), None)
    );
    assert_eq!(
        m.toolkit_python("", fallback),
        ("fallback-python".into(), None)
    );
    let groups = m.managed_groups(["trident", "agama", "linetools", "galpy"]);
    assert_eq!(
        groups,
        vec![("cgm", managed.0.clone())],
        "once per installed group"
    );
    std::fs::remove_dir_all(&root).unwrap();
}

#[test]
fn lab_manifests_name_the_group_their_package_maps_to() {
    let dir = crate::labs_api::locate_toolkits_dir().expect("toolkits/");
    let mut seen = 0;
    for entry in std::fs::read_dir(&dir).unwrap().flatten() {
        let Ok(text) = std::fs::read_to_string(entry.path().join("toolkit.toml")) else {
            continue;
        };
        let field = |k: &str| {
            text.lines()
                .find(|l| l.trim_start().starts_with(&format!("{k} ")))
                .and_then(|l| l.split('"').nth(1))
                .map(str::to_string)
        };
        let (env, import) = (field("env"), field("import").unwrap());
        assert_eq!(
            env.as_deref(),
            group_for_toolkit(&import),
            "{:?}",
            entry.path()
        );
        seen += 1;
    }
    assert!(seen > 0);
}

#[test]
fn status_overlay_takes_routed_rows_from_the_group_probe() {
    let mut base = json!({
        "packages": [
            { "name": "VoigtFit", "installed": false, "version": null },
            { "name": "agama", "installed": true, "version": "1.0" },
            { "name": "trident", "installed": true, "version": "1.3" },
        ],
        "libraries": { "pyneb": { "name": "pyneb", "available": false } },
    });
    let probe = Ok(json!({
        "packages": [
            { "name": "VoigtFit", "installed": true, "version": "3.23.2" },
            { "name": "agama", "installed": false, "version": null },
        ],
        "libraries": { "pyneb": { "name": "pyneb", "available": true, "version": "1.1.32" } },
    }));
    let keys = ("packages", "name", "installed");
    overlay_status_rows(&mut base, &probe, "cgm", keys, group_for_toolkit);
    let rows = &base["packages"];
    assert_eq!(rows[0]["installed"], true);
    assert_eq!(rows[0]["version"], "3.23.2");
    assert_eq!(rows[0]["env_group"], "cgm");
    assert_eq!(
        rows[1]["installed"], true,
        "agama has no group: default interpreter"
    );
    assert!(rows[1].get("env_group").is_none());
    assert_eq!(rows[2]["installed"], false, "missing from the env probe");
    let keys = ("libraries", "name", "available");
    overlay_status_rows(&mut base, &probe, "cgm", keys, group_for_toolkit);
    assert_eq!(base["libraries"]["pyneb"]["available"], true);
    let failed = Err("crashed".to_string());
    overlay_status_rows(
        &mut base,
        &failed,
        "cgm",
        ("packages", "name", "installed"),
        |_| Some("cgm"),
    );
    assert!(base["packages"]
        .as_array()
        .unwrap()
        .iter()
        .all(|r| r["installed"] == false));
}

#[test]
fn a_managed_interpreter_does_not_inherit_the_parents_python_path() {
    let envs = |group| {
        let mut cmd = tokio::process::Command::new("python");
        isolate_managed_python(&mut cmd, group);
        cmd.as_std()
            .get_envs()
            .map(|(k, v)| (k.to_string_lossy().into_owned(), v.map(|v| v.to_owned())))
            .collect::<Vec<_>>()
    };
    let managed = envs(Some("cgm"));
    for var in ["PYTHONPATH", "PYTHONHOME", "PYTHONUSERBASE"] {
        assert!(managed.contains(&(var.to_string(), None)), "{var} removed");
    }
    assert!(managed.contains(&("PYTHONNOUSERSITE".to_string(), Some("1".into()))));
    assert!(
        envs(None).is_empty(),
        "the default interpreter is left as before"
    );
}

/// A managed env whose interpreter is a script: it answers the lab probe (`-I -c`) with a
/// version, worker `status` with fixed rows and any other worker call with a marker.
#[cfg(unix)]
fn fake_installed_env(root: &Path, group: &str) -> PathBuf {
    use std::os::unix::fs::PermissionsExt;
    let name = format!("{}-{}", lock_hash(group), lock_hash("fake"));
    let env = root.join("envs").join(group).join(&name);
    let py = venv_python(&env);
    std::fs::create_dir_all(py.parent().unwrap()).unwrap();
    std::fs::write(
        &py,
        r#"#!/bin/sh
case "$1" in -I) echo 9.9.9; exit 0;; esac
case "$2" in
  status|--status) echo '{"python_version":"3.12.14","any_upstream_installed":true,"libraries":[{"name":"colossus","installed":true,"version":"9.9.9"}]}';;
  *) cat >/dev/null; echo '{"engine_mode":"fake-managed-env"}';;
esac
"#,
    )
    .unwrap();
    std::fs::set_permissions(&py, std::fs::Permissions::from_mode(0o755)).unwrap();
    std::fs::write(root.join("envs").join(group).join("current"), &name).unwrap();
    py
}

#[cfg(unix)]
#[tokio::test]
async fn labs_and_workers_run_in_the_installed_group_env_and_report_it() {
    use http_body_util::BodyExt;
    use tower::ServiceExt;
    if std::env::var_os("CGS_PYTHON").is_some() {
        return; // the override wins for every group by design
    }
    let root = crate::test_temp::unique_test_dir("envs-wired-root");
    fake_installed_env(&root, "cgm");
    let app_dir = crate::test_temp::unique_test_dir("envs-wired-app");
    let app = crate::build_router(
        AppState::new(app_dir.join("ui-nonexistent"), app_dir.join("cache"))
            .with_envs_manager(EnvsManager::new(Some(root.clone()), Vec::new())),
    );
    let call = |method: &str, uri: &str, body: Option<Value>| {
        let req = axum::http::Request::builder()
            .method(method)
            .uri(uri)
            .header("content-type", "application/json")
            .body(axum::body::Body::from(
                body.map_or(String::new(), |b| b.to_string()),
            ))
            .unwrap();
        let app = app.clone();
        async move {
            let resp = app.oneshot(req).await.unwrap();
            let code = resp.status();
            let bytes = resp.into_body().collect().await.unwrap().to_bytes();
            (
                code,
                serde_json::from_slice::<Value>(&bytes).unwrap_or(Value::Null),
            )
        }
    };

    // colossus is a cgm member (`auto` + HMF resolves to it): the run uses the managed env.
    let (code, v) = call(
        "POST",
        "/api/upstream-dynamics/run",
        Some(json!({ "engine": "auto", "workflow": "hmf" })),
    )
    .await;
    assert_eq!(code, StatusCode::OK, "{v}");
    assert_eq!(v["engine_mode"], "fake-managed-env");
    assert_eq!(v["env_group"], "cgm");

    let wave: Vec<f64> = (0..64).map(|i| 1260.0 + i as f64 * 0.05).collect();
    let (code, v) = call(
        "POST",
        "/api/upstream-spec/run-step",
        Some(json!({ "step": "voigt_fit", "wave_a": wave, "flux": vec![1.0; 64] })),
    )
    .await;
    assert_eq!(code, StatusCode::OK, "{v}");
    assert_eq!(v["engine_mode"], "fake-managed-env");
    assert_eq!(v["env_group"], "cgm");

    // The lab probe reports the managed env, and the manifest's group.
    let (code, v) = call("GET", "/api/labs/pyneb", None).await;
    assert_eq!(code, StatusCode::OK, "{v}");
    assert_eq!(v["engine"]["version"], "9.9.9");
    assert_eq!(v["engine"]["env_group"], "cgm");
    assert_eq!(v["engine"]["env"], "cgm");

    // Status: the colossus row comes from the cgm env; rows of other engines do not.
    let (code, v) = call("GET", "/api/upstream-dynamics/status?refresh=true", None).await;
    assert_eq!(code, StatusCode::OK, "{v}");
    let rows = v["libraries"].as_array().unwrap();
    let row = |n: &str| rows.iter().find(|r| r["name"] == n).unwrap().clone();
    assert_eq!(row("colossus")["version"], "9.9.9");
    assert_eq!(row("colossus")["env_group"], "cgm");
    assert!(row("galpy").get("env_group").is_none());
    assert_eq!(v["any_upstream_installed"], true);

    // dyn is not installed: galpy keeps the default interpreter and says so.
    let (code, v) = call(
        "POST",
        "/api/upstream-dynamics/run",
        Some(json!({ "engine": "galpy", "workflow": "orbit", "t_max_gyr": 0.2, "n_steps": 40 })),
    )
    .await;
    assert_eq!(code, StatusCode::OK, "{v}");
    assert_ne!(v["engine_mode"], "fake-managed-env");
    assert_eq!(v["env_group"], Value::Null);
    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn plan_is_frozen_managed_and_confined_to_the_env_dir() {
    let root = PathBuf::from("/managed/root");
    let m = EnvsManager::new(Some(root.clone()), vec![mini()]);
    let env_dir = root
        .join("envs/mini")
        .join(format!("{}-{}", lock_hash("l"), lock_hash("o")));
    let steps = m.plan(Path::new("/opt/uv"), &env_dir);
    let phases: Vec<&str> = steps.iter().map(|s| s.phase).collect();
    assert_eq!(phases, ["python", "sync", "verify", "selftest"]);
    let args = |i: usize| {
        steps[i]
            .args
            .iter()
            .map(|a| a.to_string_lossy().to_string())
            .collect::<Vec<_>>()
    };
    let sync = args(1);
    for flag in [
        "--frozen",
        "--no-install-project",
        "--managed-python",
        "--python",
        "3.12",
    ] {
        assert!(
            sync.contains(&flag.to_string()),
            "sync lacks {flag}: {sync:?}"
        );
    }
    assert!(sync.contains(&env_dir.join("project").display().to_string()));
    assert!(args(2).contains(&"--check".to_string()));
    assert!(
        args(0).contains(&"--no-bin".to_string()),
        "uv must not write into ~/.local/bin"
    );
    assert_eq!(steps[3].program, venv_python(&env_dir));
    assert_eq!(args(3)[0], "-I");

    let env: HashMap<String, String> = m
        .step_env(&env_dir)
        .into_iter()
        .map(|(k, v)| {
            (
                k.to_string_lossy().to_string(),
                v.to_string_lossy().to_string(),
            )
        })
        .collect();
    assert_eq!(env["UV_NO_CONFIG"], "1");
    assert_eq!(
        PathBuf::from(&env["UV_PROJECT_ENVIRONMENT"]),
        env_dir.join("venv")
    );
    assert!(PathBuf::from(&env["UV_CACHE_DIR"]).starts_with(&root));
    assert!(PathBuf::from(&env["UV_PYTHON_INSTALL_DIR"]).starts_with(&root));
    // Nothing that could redirect an install is inherited.
    for k in env.keys() {
        assert!(!k.starts_with("PIP_"), "{k}");
        assert!(
            !k.starts_with("UV_")
                || [
                    "UV_NO_CONFIG",
                    "UV_PYTHON_DOWNLOADS",
                    "UV_CACHE_DIR",
                    "UV_PYTHON_INSTALL_DIR",
                    "UV_PYTHON_BIN_DIR",
                    "UV_PROJECT_ENVIRONMENT"
                ]
                .contains(&k.as_str()),
            "{k}"
        );
    }
}

#[test]
fn ids_and_paths_from_requests_are_validated() {
    let m = EnvsManager::new(Some(PathBuf::from("/r")), vec![mini()]);
    assert!(m.op_log_path("../../etc/passwd").is_none());
    assert!(m.op_log_path("0123456789abcdeg").is_none());
    assert_eq!(
        m.op_log_path("0123456789abcdef").unwrap(),
        PathBuf::from("/r/ops/0123456789abcdef.ndjson")
    );
    assert!(m.group("../mini").is_none());
    assert!(m.remove("../../home").is_err());
    assert!(!is_env_dir_name("../0123456789abcdef-0123456789abc"));
}

// ---------------------------------------------------------------------------------------------
// Pinned uv bootstrap
// ---------------------------------------------------------------------------------------------

#[test]
fn uv_pins_cover_every_desktop_target_with_a_sha256() {
    let assets = [
        "uv-x86_64-unknown-linux-musl.tar.gz",
        "uv-aarch64-unknown-linux-musl.tar.gz",
        "uv-x86_64-apple-darwin.tar.gz",
        "uv-aarch64-apple-darwin.tar.gz",
        "uv-x86_64-pc-windows-msvc.zip",
        "uv-aarch64-pc-windows-msvc.zip",
    ];
    for a in assets {
        let pin = uv_pin_for(UV_PINS, a).unwrap_or_else(|| panic!("{a} is not pinned"));
        assert_eq!(pin.sha256.len(), 64);
        assert!(
            pin.version.split('.').all(|n| n.parse::<u32>().is_ok()),
            "{pin:?}"
        );
        assert_eq!(
            pin.url,
            format!(
                "https://github.com/astral-sh/uv/releases/download/{}/{a}",
                pin.version
            )
        );
    }
    if let Some(a) = host_uv_asset() {
        assert!(assets.contains(&a));
        assert_eq!(
            EnvsManager::new(None, vec![]).uv_pin,
            uv_pin_for(UV_PINS, a)
        );
    }
    assert_eq!(uv_pin_for(UV_PINS, "uv-sparc.tar.gz"), None);
    assert_eq!(uv_pin_for("1.0\nnot-hex  uv-x.zip\n", "uv-x.zip"), None);
}

#[cfg(unix)]
fn test_pin(bytes: &[u8], asset: &str, url: String) -> UvPin {
    UvPin {
        version: "9.9.9".into(),
        asset: asset.into(),
        sha256: cgs_core::derived_cache::sha256_hex(bytes),
        url,
    }
}

#[test]
fn uv_zip_member_is_found_by_file_name_only() {
    use std::io::Write as _;
    let mut w = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    let opt = zip::write::SimpleFileOptions::default();
    w.start_file("uvx.exe", opt).unwrap();
    w.write_all(b"not me").unwrap();
    w.start_file("uv.exe", opt).unwrap();
    w.write_all(b"MZ fake uv").unwrap();
    let zip = w.finish().unwrap().into_inner();
    assert_eq!(
        archive_member(&zip, "uv-x.zip", "uv.exe").unwrap(),
        b"MZ fake uv"
    );
    assert!(archive_member(&zip, "uv-x.zip", "uvw.exe").is_err());
}

/// `uv-test/uv` (the script given) plus a decoy `uvx`, packed by the system tar.
#[cfg(unix)]
fn fake_uv_tarball(dir: &Path, script: &[u8]) -> Vec<u8> {
    let src = dir.join("pack").join("uv-test");
    std::fs::create_dir_all(&src).unwrap();
    std::fs::write(src.join("uv"), script).unwrap();
    std::fs::write(src.join("uvx"), b"decoy").unwrap();
    let out = dir.join("uv-test.tar.gz");
    let st = std::process::Command::new("tar")
        .arg("-czf")
        .arg(&out)
        .arg("-C")
        .arg(dir.join("pack"))
        .arg("uv-test")
        .status()
        .unwrap();
    assert!(st.success());
    std::fs::read(out).unwrap()
}

#[cfg(unix)]
#[test]
fn uv_archive_is_sha256_checked_before_anything_is_unpacked() {
    use std::os::unix::fs::PermissionsExt;
    let dir = crate::test_temp::unique_test_dir("envs-uv-archive");
    let tgz = fake_uv_tarball(&dir, b"#!/bin/sh\necho uv 9.9.9\n");
    let tools = dir.join("tools");
    std::fs::create_dir_all(&tools).unwrap();
    let pin = test_pin(&tgz, "uv-test.tar.gz", String::new());

    let mut bad = tgz.clone();
    let n = bad.len() - 1;
    bad[n] ^= 1;
    let err = install_uv_archive(&bad, &pin, &tools, "op1").unwrap_err();
    assert!(err.contains("sha256"), "{err}");
    assert_eq!(
        std::fs::read_dir(&tools).unwrap().count(),
        0,
        "a mismatch leaves nothing"
    );

    let exe = install_uv_archive(&tgz, &pin, &tools, "op1").unwrap();
    assert_eq!(exe, tools.join("9.9.9").join("uv"));
    assert_eq!(std::fs::read(&exe).unwrap(), b"#!/bin/sh\necho uv 9.9.9\n");
    assert_eq!(
        std::fs::metadata(&exe).unwrap().permissions().mode() & 0o777,
        0o755
    );
    let names: Vec<_> = std::fs::read_dir(&tools)
        .unwrap()
        .flatten()
        .map(|e| e.file_name())
        .collect();
    assert_eq!(names, ["9.9.9"], "no staging dir left behind");
    assert_eq!(
        std::fs::read_dir(tools.join("9.9.9")).unwrap().count(),
        1,
        "only uv"
    );
    // A second op (or a racing one) keeps the installed copy.
    assert_eq!(install_uv_archive(&tgz, &pin, &tools, "op2").unwrap(), exe);
    let _ = std::fs::remove_dir_all(&dir);
}

// ---------------------------------------------------------------------------------------------
// Manager behaviour with a fake uv (unix shell scripts)
// ---------------------------------------------------------------------------------------------

#[cfg(unix)]
mod fake_uv {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    /// A fake `uv`: `python install` succeeds; `sync` creates `venv/bin/python` (itself a fake that
    /// writes the self-test JSON) unless the mode file says `fail` or `sleep`.
    /// Temp dir removed on drop.
    pub struct Tmp(pub PathBuf);
    impl std::ops::Deref for Tmp {
        type Target = Path;
        fn deref(&self) -> &Path {
            &self.0
        }
    }
    impl Drop for Tmp {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    pub fn setup(tag: &str) -> (Tmp, PathBuf) {
        let dir = Tmp(crate::test_temp::unique_test_dir(tag));
        std::fs::create_dir_all(&*dir).unwrap();
        let mode = dir.join("mode");
        std::fs::write(&mode, "ok").unwrap();
        let uv = dir.join("uv");
        let script = format!(
            r#"#!/bin/sh
MODE=$(cat '{mode}')
case "$1" in
  python) echo "fake python install"; exit 0 ;;
  sync)
    for a in "$@"; do [ "$a" = "--check" ] && {{ echo "Would make no changes"; exit 0; }}; done
    echo "Resolved 3 packages"
    if [ "$MODE" = fail ]; then echo "error: hash mismatch" >&2; exit 1; fi
    if [ "$MODE" = sleep ]; then echo "syncing"; sleep 30; fi
    if [ "$MODE" = slow ]; then echo "syncing"; sleep 0.5; fi
    if [ "$MODE" = latin1 ]; then printf 'caf\351 compiler note\n'; printf 'warn \377\n' >&2; sleep 0.3; fi
    mkdir -p "$UV_PROJECT_ENVIRONMENT/bin"
    printf '#!/bin/sh\nfor last; do :; done\necho "{{\\"ok\\": true}}" > "$last"\necho "import numpy: ok"\n' > "$UV_PROJECT_ENVIRONMENT/bin/python"
    chmod +x "$UV_PROJECT_ENVIRONMENT/bin/python"
    echo "Installed 3 packages"; exit 0 ;;
esac
exit 2
"#,
            mode = mode.display()
        );
        std::fs::write(&uv, script).unwrap();
        std::fs::set_permissions(&uv, std::fs::Permissions::from_mode(0o755)).unwrap();
        (dir, uv)
    }

    pub fn manager(dir: &Path, uv: &Path, spec: GroupSpec) -> Arc<EnvsManager> {
        Arc::new(
            EnvsManager::new(Some(dir.join("root")), vec![spec])
                .with_uv(uv.to_path_buf())
                .with_net_check(NetCheck::Fixed(Ok(()))),
        )
    }

    pub async fn wait_done(m: &EnvsManager, op: &str) -> Value {
        let path = m.op_log_path(op).unwrap();
        for _ in 0..400 {
            let text = std::fs::read_to_string(&path).unwrap_or_default();
            if let Some(done) = text
                .lines()
                .filter_map(|l| serde_json::from_str::<Value>(l).ok())
                .find(|v| v["t"] == "done")
            {
                // `finished` is set right after the done frame.
                for _ in 0..100 {
                    if !m.is_running(op) {
                        break;
                    }
                    tokio::time::sleep(Duration::from_millis(10)).await;
                }
                return done;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        panic!("op {op} never finished");
    }

    pub async fn wait_for_line(m: &EnvsManager, op: &str, needle: &str) {
        let path = m.op_log_path(op).unwrap();
        for _ in 0..400 {
            if std::fs::read_to_string(&path)
                .unwrap_or_default()
                .contains(needle)
            {
                return;
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
        panic!("{needle:?} never logged");
    }

    pub fn env_dirs(m: &EnvsManager, group: &str) -> Vec<String> {
        let gdir = m.root().unwrap().join("envs").join(group);
        let mut v: Vec<String> = std::fs::read_dir(gdir)
            .map(|rd| {
                rd.flatten()
                    .map(|e| e.file_name().to_string_lossy().to_string())
                    .filter(|n| is_env_dir_name(n))
                    .collect()
            })
            .unwrap_or_default();
        v.sort();
        v
    }

    pub fn state(m: &EnvsManager) -> String {
        m.status(false)["groups"][0]["state"]
            .as_str()
            .unwrap()
            .to_string()
    }
}

#[cfg(unix)]
#[tokio::test]
async fn install_runs_every_phase_then_activates_and_reports_ready() {
    let (dir, uv) = fake_uv::setup("envs-install-ok");
    let m = fake_uv::manager(&dir, &uv, mini());
    assert_eq!(fake_uv::state(&m), "absent");
    let op = m.start("mini", "install").await.unwrap();
    let done = fake_uv::wait_done(&m, &op).await;
    assert_eq!(done["ok"], true, "{done}");
    let log = std::fs::read_to_string(m.op_log_path(&op).unwrap()).unwrap();
    for phase in [
        "\"python\"",
        "\"sync\"",
        "\"verify\"",
        "\"selftest\"",
        "Installed 3 packages",
        "import numpy: ok",
    ] {
        assert!(log.contains(phase), "missing {phase} in {log}");
    }
    let status = m.status(true);
    let g = &status["groups"][0];
    assert_eq!(g["state"], "ready", "{g}");
    assert_eq!(g["installed_lock"], g["bundled_lock"]);
    assert_eq!(g["selftest"]["ok"], true);
    assert!(g["size_bytes"].as_u64().unwrap() > 0);
    assert_eq!(g["packages"][1]["git"], true);
    let cur = m.current_dir("mini").unwrap();
    assert!(venv_python(&cur).is_file());
    if std::env::var_os("CGS_PYTHON").is_none() {
        assert_eq!(
            m.managed_python_for_group("mini").unwrap(),
            venv_python(&cur)
        );
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = std::fs::metadata(m.root().unwrap())
            .unwrap()
            .permissions()
            .mode();
        assert_eq!(mode & 0o077, 0, "root must be private");
    }
}

#[cfg(unix)]
#[tokio::test]
async fn a_failed_install_leaves_nothing_behind() {
    let (dir, uv) = fake_uv::setup("envs-install-fail");
    std::fs::write(dir.join("mode"), "fail").unwrap();
    let m = fake_uv::manager(&dir, &uv, mini());
    let op = m.start("mini", "install").await.unwrap();
    let done = fake_uv::wait_done(&m, &op).await;
    assert_eq!(done["ok"], false);
    assert!(
        done["error"].as_str().unwrap().contains("sync failed"),
        "{done}"
    );
    // The reason is in the error, and survives in the status for a UI that reloads.
    assert!(done["error"].as_str().unwrap().contains("hash mismatch"), "{done}");
    let g = m.status(false)["groups"][0].clone();
    assert!(g["last_error"]["error"].as_str().unwrap().contains("hash mismatch"), "{g}");
    assert!(fake_uv::env_dirs(&m, "mini").is_empty());
    assert_eq!(fake_uv::state(&m), "absent");
}

#[cfg(unix)]
#[tokio::test]
async fn non_utf8_build_output_is_logged_and_does_not_break_the_install() {
    // Compilers in a non-UTF-8 locale (MSVC code pages, latin-1) must not end the pipe reader:
    // a closed pipe kills the build with SIGPIPE on its next write.
    let (dir, uv) = fake_uv::setup("envs-latin1");
    std::fs::write(dir.join("mode"), "latin1").unwrap();
    let m = fake_uv::manager(&dir, &uv, mini());
    let op = m.start("mini", "install").await.unwrap();
    let done = fake_uv::wait_done(&m, &op).await;
    assert_eq!(done["ok"], true, "{done}");
    let log = std::fs::read_to_string(m.op_log_path(&op).unwrap()).unwrap();
    for line in [
        "caf\u{FFFD} compiler note",
        "warn \u{FFFD}",
        "Installed 3 packages",
    ] {
        assert!(log.contains(line), "missing {line:?} in {log}");
    }
    assert_eq!(fake_uv::state(&m), "ready");
}

#[cfg(unix)]
#[tokio::test]
async fn cancel_kills_the_build_and_keeps_the_working_env() {
    let (dir, uv) = fake_uv::setup("envs-cancel");
    let m = fake_uv::manager(&dir, &uv, mini());
    let op = m.start("mini", "install").await.unwrap();
    assert_eq!(fake_uv::wait_done(&m, &op).await["ok"], true);
    let live = fake_uv::env_dirs(&m, "mini");
    assert_eq!(live.len(), 1);

    std::fs::write(dir.join("mode"), "sleep").unwrap();
    let op2 = m.start("mini", "repair").await.unwrap();
    fake_uv::wait_for_line(&m, &op2, "syncing").await;
    assert_eq!(fake_uv::state(&m), "installing");
    assert_eq!(
        fake_uv::env_dirs(&m, "mini").len(),
        2,
        "repair builds in a fresh dir"
    );
    // A second op on the same group is refused while one runs.
    assert_eq!(
        m.start("mini", "update").await.unwrap_err().0,
        StatusCode::CONFLICT
    );
    assert_eq!(m.remove("mini").unwrap_err().0, StatusCode::CONFLICT);

    let t0 = std::time::Instant::now();
    assert!(m.cancel(&op2));
    let done = fake_uv::wait_done(&m, &op2).await;
    assert!(
        t0.elapsed() < Duration::from_secs(10),
        "cancel must not wait for the sleep"
    );
    assert_eq!(done["cancelled"], true, "{done}");
    assert_eq!(
        fake_uv::env_dirs(&m, "mini"),
        live,
        "the staging dir is deleted, current untouched"
    );
    assert_eq!(fake_uv::state(&m), "ready");
    assert!(!m.cancel(&op2), "a finished op cannot be cancelled");
}

#[cfg(unix)]
#[tokio::test]
async fn a_hung_build_times_out_and_is_cleaned_up() {
    let (dir, uv) = fake_uv::setup("envs-timeout");
    std::fs::write(dir.join("mode"), "sleep").unwrap();
    let m = Arc::new(
        EnvsManager::new(Some(dir.join("root")), vec![mini()])
            .with_uv(uv)
            .with_net_check(NetCheck::Fixed(Ok(())))
            .with_timeout(Duration::from_secs(1)),
    );
    let op = m.start("mini", "install").await.unwrap();
    let done = fake_uv::wait_done(&m, &op).await;
    assert!(
        done["error"].as_str().unwrap().contains("Timed out"),
        "{done}"
    );
    assert!(fake_uv::env_dirs(&m, "mini").is_empty());
}

#[cfg(unix)]
#[tokio::test]
async fn offline_refuses_before_touching_disk_and_remove_frees_the_group() {
    let (dir, uv) = fake_uv::setup("envs-offline");
    let offline = Arc::new(
        EnvsManager::new(Some(dir.join("root")), vec![mini()])
            .with_uv(uv.clone())
            .with_net_check(NetCheck::Fixed(Err(
                "Offline: cannot reach https://pypi.org/simple/".into(),
            ))),
    );
    let (code, msg) = offline.start("mini", "install").await.unwrap_err();
    assert_eq!(code, StatusCode::SERVICE_UNAVAILABLE);
    assert!(msg.contains("Offline"));
    assert!(fake_uv::env_dirs(&offline, "mini").is_empty());

    let m = fake_uv::manager(&dir, &uv, mini());
    let op = m.start("mini", "install").await.unwrap();
    fake_uv::wait_done(&m, &op).await;
    assert_eq!(fake_uv::state(&m), "ready");
    assert!(m.remove("mini").unwrap() > 0);
    assert_eq!(fake_uv::state(&m), "absent");
    assert_eq!(
        m.start("nope", "install").await.unwrap_err().0,
        StatusCode::NOT_FOUND
    );
}

#[cfg(unix)]
#[tokio::test]
async fn a_newer_bundled_lock_shows_update_available_with_the_changes() {
    let (dir, uv) = fake_uv::setup("envs-update");
    let m = fake_uv::manager(&dir, &uv, mini());
    let op = m.start("mini", "install").await.unwrap();
    fake_uv::wait_done(&m, &op).await;
    let first = m.current_dir("mini").unwrap();

    let newer = GroupSpec::new(
        "mini",
        MINI_PYPROJECT,
        &MINI_LOCK.replace("version = \"2.0.0\"", "version = \"2.1.0\""),
    );
    let m2 = fake_uv::manager(&dir, &uv, newer);
    let g = m2.status(false)["groups"][0].clone();
    assert_eq!(g["state"], "update-available");
    assert_eq!(
        g["changes"][0],
        json!({ "name": "numpy", "from": "2.0.0", "to": "2.1.0" })
    );
    assert_eq!(g["packages"][0]["installed_version"], "2.0.0");

    let op = m2.start("mini", "update").await.unwrap();
    assert_eq!(fake_uv::wait_done(&m2, &op).await["ok"], true);
    assert_eq!(fake_uv::state(&m2), "ready");
    // The old env is kept as the rollback target.
    let gdir = m2.root().unwrap().join("envs/mini");
    let previous = std::fs::read_to_string(gdir.join("previous")).unwrap();
    assert_eq!(gdir.join(previous.trim()), first);
    assert!(first.is_dir());
}

#[cfg(unix)]
#[tokio::test]
async fn a_dangling_pointer_is_reported_broken_and_crash_leftovers_are_swept() {
    let (dir, uv) = fake_uv::setup("envs-broken");
    let m = fake_uv::manager(&dir, &uv, mini());
    let gdir = dir.join("root/envs/mini");
    std::fs::create_dir_all(&gdir).unwrap();
    let ghost = format!("{}-{}", lock_hash("a"), lock_hash("b"));
    let leftover = gdir.join(format!("{}-{}", lock_hash("c"), lock_hash("d")));
    std::fs::create_dir_all(&leftover).unwrap();
    std::fs::write(gdir.join("current"), &ghost).unwrap();
    std::fs::write(gdir.join("unrelated.txt"), "keep").unwrap();
    assert_eq!(fake_uv::state(&m), "broken");
    assert!(
        !leftover.exists(),
        "unreferenced env dirs are swept when idle"
    );
    assert!(
        gdir.join("unrelated.txt").exists(),
        "only manager-named dirs are deleted"
    );
    // Repair from broken works.
    let op = m.start("mini", "repair").await.unwrap();
    assert_eq!(fake_uv::wait_done(&m, &op).await["ok"], true);
    assert_eq!(fake_uv::state(&m), "ready");
}

#[cfg(unix)]
#[tokio::test]
async fn routes_are_gated_and_events_replay_the_op_log() {
    use tower::ServiceExt;
    let (dir, uv) = fake_uv::setup("envs-routes");
    let mgr = || {
        EnvsManager::new(Some(dir.join("root")), vec![mini()])
            .with_uv(uv.clone())
            .with_net_check(NetCheck::Fixed(Ok(())))
    };
    // AppState's test guard deletes its dir when the last state drops, so keep it apart from uv.
    let app_dir = crate::test_temp::unique_test_dir("envs-routes-app");
    let state = || {
        AppState::new(app_dir.join("ui-nonexistent"), app_dir.join("cache"))
            .with_envs_manager(mgr())
    };
    let req = |method: &str, uri: &str, token: Option<&str>| {
        let mut b = axum::http::Request::builder().method(method).uri(uri);
        if let Some(t) = token {
            b = b.header("authorization", format!("Bearer {t}"));
        }
        b.body(axum::body::Body::empty()).unwrap()
    };

    let remote = state();
    remote.notebook.set_bind_addr("0.0.0.0:8790");
    let resp = crate::build_router(remote)
        .oneshot(req("POST", "/api/envs/mini/install", None))
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::FORBIDDEN);
    let open = state().with_terminal_enabled(false);
    for (m, uri) in [
        ("POST", "/api/envs/mini/install"),
        ("POST", "/api/envs/mini/remove"),
        ("DELETE", "/api/envs/cache"),
        ("POST", "/api/envs/ops/0123456789abcdef/cancel"),
    ] {
        let resp = crate::build_router(open.clone())
            .oneshot(req(m, uri, None))
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::FORBIDDEN, "{m} {uri}");
    }
    let authed = state().with_auth_token("envs-secret");
    let resp = crate::build_router(authed.clone())
        .oneshot(req("GET", "/api/envs", None))
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::UNAUTHORIZED);

    let app = crate::build_router(authed.clone());
    let resp = app
        .clone()
        .oneshot(req("GET", "/api/envs?sizes=1", Some("envs-secret")))
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let resp = app
        .clone()
        .oneshot(req(
            "POST",
            "/api/envs/mini/frobnicate",
            Some("envs-secret"),
        ))
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::NOT_FOUND);
    let resp = app
        .clone()
        .oneshot(req(
            "GET",
            "/api/envs/ops/..%2F..%2Fx/events",
            Some("envs-secret"),
        ))
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::NOT_FOUND);

    let resp = app
        .clone()
        .oneshot(req("POST", "/api/envs/mini/install", Some("envs-secret")))
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::ACCEPTED);
    let body = http_body_util::BodyExt::collect(resp.into_body())
        .await
        .unwrap()
        .to_bytes();
    let op = serde_json::from_slice::<Value>(&body).unwrap()["op_id"]
        .as_str()
        .unwrap()
        .to_string();
    let resp = app
        .clone()
        .oneshot(req(
            "GET",
            &format!("/api/envs/ops/{op}/events"),
            Some("envs-secret"),
        ))
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let body = http_body_util::BodyExt::collect(resp.into_body())
        .await
        .unwrap()
        .to_bytes();
    let frames: Vec<Value> = String::from_utf8_lossy(&body)
        .lines()
        .map(|l| serde_json::from_str(l).unwrap())
        .collect();
    assert_eq!(frames.first().unwrap()["t"], "start");
    assert_eq!(frames.last().unwrap()["t"], "done");
    assert_eq!(frames.last().unwrap()["ok"], true, "{frames:?}");
    // Replaying a finished op returns the same log.
    let resp = app
        .oneshot(req(
            "GET",
            &format!("/api/envs/ops/{op}/events"),
            Some("envs-secret"),
        ))
        .await
        .unwrap();
    let body2 = http_body_util::BodyExt::collect(resp.into_body())
        .await
        .unwrap()
        .to_bytes();
    assert_eq!(body, body2);
}

#[cfg(unix)]
#[tokio::test]
async fn a_missing_uv_is_fetched_from_the_bundle_or_the_release_then_installs() {
    let (dir, fake) = fake_uv::setup("envs-uv-bootstrap");
    let tgz = fake_uv_tarball(&dir, &std::fs::read(&fake).unwrap());

    // 1. The archive shipped with the app (toolkits/envs) is used without any download.
    let bundle = dir.join("bundle");
    std::fs::create_dir_all(&bundle).unwrap();
    std::fs::write(bundle.join("uv-test.tar.gz"), &tgz).unwrap();
    let pin = test_pin(
        &tgz,
        "uv-test.tar.gz",
        "http://127.0.0.1:9/unreachable".into(),
    );
    let m = Arc::new(
        EnvsManager::new(Some(dir.join("root")), vec![mini()])
            .with_uv_bootstrap_only(Some(pin.clone()), Some(bundle))
            .with_net_check(NetCheck::Fixed(Ok(()))),
    );
    assert_eq!(m.find_uv(), None);
    assert_eq!(
        m.status(false)["uv_bootstrap"],
        "9.9.9",
        "the UI enables Install"
    );
    let op = m.start("mini", "install").await.unwrap();
    let done = fake_uv::wait_done(&m, &op).await;
    let log = std::fs::read_to_string(m.op_log_path(&op).unwrap()).unwrap();
    assert_eq!(done["ok"], true, "{log}");
    assert!(m.status(false)["uv_bootstrap"].is_null());
    assert!(
        log.contains(r#"{"of":5,"phase":"uv","step":1,"t":"phase"}"#),
        "{log}"
    );
    assert!(
        log.contains(r#"{"of":5,"phase":"selftest","step":5,"t":"phase"}"#),
        "{log}"
    );
    assert!(log.contains("Using the bundled uv 9.9.9"), "{log}");
    let managed = dir
        .join("root")
        .join("tools")
        .join("uv")
        .join("9.9.9")
        .join("uv");
    assert_eq!(m.find_uv(), Some(managed.clone()));
    assert_eq!(fake_uv::state(&m), "ready");

    // 2. No bundle: downloaded from the pinned URL; a wrong hash installs nothing.
    let served = tgz.clone();
    let app = axum::Router::new().route(
        "/uv-test.tar.gz",
        axum::routing::get(move || {
            let b = served.clone();
            async move { b }
        }),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    let url = format!("http://{addr}/uv-test.tar.gz");
    let mut wrong = test_pin(&tgz, "uv-test.tar.gz", url.clone());
    wrong.sha256 = "0".repeat(64);
    let m2 = Arc::new(
        EnvsManager::new(Some(dir.join("root2")), vec![mini()])
            .with_uv_bootstrap_only(Some(wrong), None)
            .with_net_check(NetCheck::Fixed(Ok(()))),
    );
    let op = m2.start("mini", "install").await.unwrap();
    let done = fake_uv::wait_done(&m2, &op).await;
    assert!(done["error"].as_str().unwrap().contains("sha256"), "{done}");
    assert_eq!(m2.find_uv(), None);
    assert_eq!(
        std::fs::read_dir(dir.join("root2").join("tools").join("uv"))
            .unwrap()
            .count(),
        0
    );
    assert_eq!(fake_uv::state(&m2), "absent");

    let m3 = Arc::new(
        EnvsManager::new(Some(dir.join("root2")), vec![mini()])
            .with_uv_bootstrap_only(Some(test_pin(&tgz, "uv-test.tar.gz", url)), None)
            .with_net_check(NetCheck::Fixed(Ok(()))),
    );
    let op = m3.start("mini", "install").await.unwrap();
    let done = fake_uv::wait_done(&m3, &op).await;
    let log = std::fs::read_to_string(m3.op_log_path(&op).unwrap()).unwrap();
    assert_eq!(done["ok"], true, "{log}");
    assert!(log.contains("downloading uv 9.9.9"), "{log}");
    assert_eq!(fake_uv::state(&m3), "ready");

    // 3. No pin for this host and no uv: refused up front, as before.
    let m4 = Arc::new(
        EnvsManager::new(Some(dir.join("root3")), vec![mini()])
            .with_uv_bootstrap_only(None, None)
            .with_net_check(NetCheck::Fixed(Ok(()))),
    );
    assert!(m4.status(false)["uv_bootstrap"].is_null());
    assert_eq!(
        m4.start("mini", "install").await.unwrap_err().0,
        StatusCode::CONFLICT
    );
}

#[cfg(unix)]
#[tokio::test]
async fn two_managers_on_one_root_respect_the_per_group_lock() {
    let (dir, uv) = fake_uv::setup("envs-two-mgrs");
    let other = GroupSpec::new("other", MINI_PYPROJECT, MINI_LOCK);
    let make = || {
        Arc::new(
            EnvsManager::new(Some(dir.join("root")), vec![mini(), other.clone()])
                .with_uv(uv.clone())
                .with_net_check(NetCheck::Fixed(Ok(()))),
        )
    };
    let a = make();
    let b = make();

    // Seed a leftover dir in `other` and a file in `cache` to test per-group isolation and cache lock.
    let other_leftover =
        dir.join("root/envs/other")
            .join(format!("{}-{}", lock_hash("x"), lock_hash("y")));
    std::fs::create_dir_all(&other_leftover).unwrap();
    let cache_file = dir.join("root/cache/uv/wheel.whl");
    std::fs::create_dir_all(cache_file.parent().unwrap()).unwrap();
    std::fs::write(&cache_file, b"cached").unwrap();

    std::fs::write(dir.join("mode"), "sleep").unwrap();
    let op = a.start("mini", "install").await.unwrap();
    fake_uv::wait_for_line(&a, &op, "syncing").await;
    let staging = fake_uv::env_dirs(&a, "mini");
    assert_eq!(staging.len(), 1, "a created its staging dir");

    // Manager B must skip sweeping `mini`, refuse `remove`/`start` on `mini`, and refuse `clear_cache`,
    // while still sweeping the unlocked `other` group.
    let _ = b.status(false);
    assert_eq!(
        fake_uv::env_dirs(&a, "mini"),
        staging,
        "B's status sweep must preserve A's staging dir"
    );
    assert!(
        !other_leftover.exists(),
        "unlocked group `other` is still swept"
    );
    assert_eq!(b.remove("mini").unwrap_err().0, StatusCode::CONFLICT);
    assert_eq!(
        fake_uv::env_dirs(&a, "mini"),
        staging,
        "refused remove must preserve A's staging dir"
    );
    assert_eq!(
        b.start("mini", "install").await.unwrap_err().0,
        StatusCode::CONFLICT
    );
    assert_eq!(b.clear_cache().unwrap_err().0, StatusCode::CONFLICT);
    assert!(cache_file.is_file(), "cache must survive while A runs");

    assert!(a.cancel(&op));
    let done = fake_uv::wait_done(&a, &op).await;
    assert_eq!(done["cancelled"], true);
    assert!(fake_uv::env_dirs(&a, "mini").is_empty());

    // Once A finishes, B can acquire the lock and install, clear cache, and remove.
    std::fs::write(dir.join("mode"), "ok").unwrap();
    let op2 = b.start("mini", "install").await.unwrap();
    assert_eq!(fake_uv::wait_done(&b, &op2).await["ok"], true);
    assert_eq!(fake_uv::state(&a), "ready");
    assert_eq!(fake_uv::state(&b), "ready");
    assert!(b.clear_cache().unwrap() > 0);
    assert!(a.remove("mini").unwrap() > 0);
    assert_eq!(fake_uv::state(&b), "absent");
}

#[cfg(unix)]
#[tokio::test]
async fn slow_repair_survives_status_and_remove_on_second_manager_and_commits() {
    let (dir, uv) = fake_uv::setup("envs-slow-repair");
    let make = || {
        Arc::new(
            EnvsManager::new(Some(dir.join("root")), vec![mini()])
                .with_uv(uv.clone())
                .with_net_check(NetCheck::Fixed(Ok(()))),
        )
    };
    let a = make();
    let b = make();

    let op1 = a.start("mini", "install").await.unwrap();
    assert_eq!(fake_uv::wait_done(&a, &op1).await["ok"], true);
    assert_eq!(fake_uv::state(&a), "ready");

    std::fs::write(dir.join("mode"), "slow").unwrap();
    let op2 = a.start("mini", "repair").await.unwrap();
    fake_uv::wait_for_line(&a, &op2, "syncing").await;
    assert_eq!(fake_uv::env_dirs(&a, "mini").len(), 2);

    // Repeated status and remove calls on B while A finishes repairing must not delete the staging dir.
    let b_status = b.clone();
    let status_task = tokio::task::spawn_blocking(move || {
        for _ in 0..8 {
            let _ = b_status.status(false);
            std::thread::sleep(Duration::from_millis(50));
        }
    });
    assert_eq!(b.remove("mini").unwrap_err().0, StatusCode::CONFLICT);
    status_task.await.unwrap();

    let done = fake_uv::wait_done(&a, &op2).await;
    assert_eq!(done["ok"], true, "{done}");
    assert_eq!(fake_uv::state(&b), "ready");
    assert_eq!(fake_uv::env_dirs(&b, "mini").len(), 2);
    if std::env::var_os("CGS_PYTHON").is_none() {
        assert!(b.managed_python_for_group("mini").is_some());
    }
}

#[test]
fn cross_process_lock_helper() {
    let Some(lock_path) = std::env::var_os("CGS_TEST_LOCK_PATH") else {
        return;
    };
    let path = PathBuf::from(lock_path);
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    let file = std::fs::OpenOptions::new()
        .create(true)
        .read(true)
        .write(true)
        .truncate(false)
        .open(&path)
        .unwrap();
    file.try_lock().expect("child should acquire group lock");
    {
        use std::io::Write;
        let mut out = std::io::stdout();
        writeln!(out, "LOCKED").unwrap();
        out.flush().unwrap();
    }
    let mut buf = Vec::new();
    let _ = std::io::Read::read_to_end(&mut std::io::stdin(), &mut buf);
}

#[cfg(unix)]
#[tokio::test]
async fn cross_process_lock_blocks_sweep_remove_start_and_clear_cache() {
    use std::io::BufRead;
    let (dir, uv) = fake_uv::setup("envs-xproc-lock");
    let m = fake_uv::manager(&dir, &uv, mini());
    let root = m.root().unwrap();
    let staging = root
        .join("envs/mini")
        .join(format!("{}-{}", lock_hash("1"), lock_hash("2")));
    std::fs::create_dir_all(&staging).unwrap();
    let cache_file = root.join("cache/uv/pkg.whl");
    std::fs::create_dir_all(cache_file.parent().unwrap()).unwrap();
    std::fs::write(&cache_file, b"data").unwrap();

    let exe = std::env::current_exe().unwrap();
    let lock_path = root.join("locks/mini.lock");
    let mut child = std::process::Command::new(exe)
        .args([
            "--exact",
            "envs::tests::cross_process_lock_helper",
            "--nocapture",
        ])
        .env("CGS_TEST_LOCK_PATH", &lock_path)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();

    let mut stdout = std::io::BufReader::new(child.stdout.take().unwrap());
    loop {
        let mut line = String::new();
        let n = stdout.read_line(&mut line).unwrap();
        assert!(n > 0, "child exited before locking {lock_path:?}");
        if line.trim() == "LOCKED" {
            break;
        }
    }

    let _ = m.status(false);
    assert!(
        staging.is_dir(),
        "status sweep must skip a group locked by another OS process"
    );
    assert_eq!(m.remove("mini").unwrap_err().0, StatusCode::CONFLICT);
    assert!(staging.is_dir());
    assert_eq!(
        m.start("mini", "install").await.unwrap_err().0,
        StatusCode::CONFLICT
    );
    assert_eq!(m.clear_cache().unwrap_err().0, StatusCode::CONFLICT);

    // Release child's lock by closing stdin and waiting for it to exit.
    drop(child.stdin.take());
    let _ = std::io::copy(&mut stdout, &mut std::io::sink());
    assert!(child.wait().unwrap().success());

    let _ = m.status(false);
    assert!(
        !staging.exists(),
        "once the other process exits, status sweeps the unreferenced dir"
    );
    assert!(m.clear_cache().unwrap() > 0);
    let op = m.start("mini", "install").await.unwrap();
    assert_eq!(fake_uv::wait_done(&m, &op).await["ok"], true);
    assert_eq!(fake_uv::state(&m), "ready");
}

#[cfg(unix)]
#[tokio::test]
async fn concurrent_in_process_status_and_remove_do_not_corrupt_install() {
    let (dir, uv) = fake_uv::setup("envs-inproc-race");
    std::fs::write(dir.join("mode"), "slow").unwrap();
    let m = fake_uv::manager(&dir, &uv, mini());

    let op = m.start("mini", "install").await.unwrap();
    let mut handles = Vec::new();
    for _ in 0..4 {
        let m2 = m.clone();
        handles.push(tokio::task::spawn_blocking(move || {
            for _ in 0..15 {
                let _ = m2.status(false);
                if let Err((code, _)) = m2.remove("mini") {
                    assert_eq!(code, StatusCode::CONFLICT);
                }
                std::thread::sleep(Duration::from_millis(15));
            }
        }));
    }
    let done = fake_uv::wait_done(&m, &op).await;
    assert_eq!(done["ok"], true, "{done}");
    for h in handles {
        h.await.unwrap();
    }
}

// ---------------------------------------------------------------------------------------------
// Real uv + PyPI (opt-in: CGS_ENVS_NETWORK_TEST=1; skipped without uv)
// ---------------------------------------------------------------------------------------------

#[tokio::test]
async fn real_uv_installs_colossus_and_rejects_a_tampered_hash() {
    if std::env::var("CGS_ENVS_NETWORK_TEST").as_deref() != Ok("1") {
        eprintln!("skipped: set CGS_ENVS_NETWORK_TEST=1 to run the real uv install test");
        return;
    }
    let Some(uv) = std::env::var_os("CGS_UV")
        .map(PathBuf::from)
        .or_else(|| find_on_path("uv"))
    else {
        eprintln!("skipped: uv not found");
        return;
    };
    let dir = crate::test_temp::unique_test_dir("envs-real-uv");
    let proj = dir.join("lockgen");
    std::fs::create_dir_all(&proj).unwrap();
    let pyproject = "[project]\nname = \"halosight-env-tiny\"\nversion = \"0\"\ndescription = \"Integration test group\"\nrequires-python = \"==3.12.*\"\ndependencies = [\n    \"colossus==1.4.0\",\n]\n\n[tool.halosight]\nselftest-imports = [\"colossus\", \"colossus.cosmology.cosmology\"]\n";
    std::fs::write(proj.join("pyproject.toml"), pyproject).unwrap();
    let out = std::process::Command::new(&uv)
        .args(["lock", "--python", "3.12", "--no-progress"])
        .current_dir(&proj)
        .env("UV_NO_CONFIG", "1")
        .env("UV_CACHE_DIR", dir.join("lockcache"))
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "uv lock failed: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    let lock = std::fs::read_to_string(proj.join("uv.lock")).unwrap();

    let m = Arc::new(
        EnvsManager::new(
            Some(dir.join("root")),
            vec![GroupSpec::new("tiny", pyproject, &lock)],
        )
        .with_uv(uv.clone()),
    );
    let op = m
        .start("tiny", "install")
        .await
        .unwrap_or_else(|e| panic!("start failed: {e:?}"));
    let done = fake_uv_free_wait(&m, &op).await;
    let log = std::fs::read_to_string(m.op_log_path(&op).unwrap()).unwrap();
    assert_eq!(done["ok"], true, "{log}");
    let g = m.status(false)["groups"][0].clone();
    assert_eq!(g["state"], "ready");
    assert_eq!(g["selftest"]["imports"]["colossus"], "ok");
    assert!(g["selftest"]["python"]
        .as_str()
        .unwrap()
        .starts_with("3.12"));
    let py = venv_python(&m.current_dir("tiny").unwrap());
    let ver = std::process::Command::new(&py)
        .args(["-c", "import colossus, sys, importlib.metadata as md; print(md.version('colossus'), sys.prefix)"])
        .output()
        .unwrap();
    let ver = String::from_utf8_lossy(&ver.stdout).to_string();
    assert!(ver.starts_with("1.4.0 "), "{ver}");
    assert!(
        ver.contains(&m.root().unwrap().display().to_string()),
        "{ver}"
    );

    // Tamper the colossus wheel hash: a fresh root (empty cache) must refuse it.
    let tampered: String = lock
        .lines()
        .map(|l| {
            if l.contains("colossus-1.4.0") && l.contains(".whl") {
                let start = l.find("sha256:").unwrap() + 7;
                format!("{}{}{}", &l[..start], "0".repeat(64), &l[start + 64..])
            } else {
                l.to_string()
            }
        })
        .collect::<Vec<_>>()
        .join("\n");
    assert_ne!(tampered, lock);
    let m2 = Arc::new(
        EnvsManager::new(
            Some(dir.join("root2")),
            vec![GroupSpec::new("tiny", pyproject, &tampered)],
        )
        .with_uv(uv),
    );
    let op = m2
        .start("tiny", "install")
        .await
        .unwrap_or_else(|e| panic!("start failed: {e:?}"));
    let done = fake_uv_free_wait(&m2, &op).await;
    let log = std::fs::read_to_string(m2.op_log_path(&op).unwrap()).unwrap();
    assert_eq!(done["ok"], false, "a tampered hash must fail: {log}");
    assert!(log.to_lowercase().contains("hash"), "{log}");
    assert_eq!(m2.status(false)["groups"][0]["state"], "absent");
    let _ = std::fs::remove_dir_all(&dir);
}

async fn fake_uv_free_wait(m: &EnvsManager, op: &str) -> Value {
    let path = m.op_log_path(op).unwrap();
    for _ in 0..(20 * 60 * 10) {
        let text = std::fs::read_to_string(&path).unwrap_or_default();
        if let Some(done) = text
            .lines()
            .filter_map(|l| serde_json::from_str::<Value>(l).ok())
            .find(|v| v["t"] == "done")
        {
            return done;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    panic!("op {op} never finished");
}

/// Every pinned archive downloads, matches its sha256 and unpacks; then a fresh root with no uv
/// anywhere bootstraps the host's pinned uv inside an install and builds a real env with it.
#[tokio::test]
async fn real_pinned_uv_archives_verify_and_bootstrap_an_install() {
    if std::env::var("CGS_ENVS_NETWORK_TEST").as_deref() != Ok("1") {
        eprintln!("skipped: set CGS_ENVS_NETWORK_TEST=1 to run the real uv bootstrap test");
        return;
    }
    let dir = crate::test_temp::unique_test_dir("envs-real-pins");
    let assets: Vec<&str> = UV_PINS
        .lines()
        .filter(|l| !l.starts_with('#'))
        .filter_map(|l| l.split_once("  ").map(|(_, a)| a.trim()))
        .collect();
    assert_eq!(assets.len(), 6);
    for a in &assets {
        let pin = uv_pin_for(UV_PINS, a).unwrap();
        let bytes = download_capped(&pin.url).await.unwrap();
        let name = if a.ends_with(".zip") { "uv.exe" } else { "uv" };
        let exe = archive_member(&bytes, a, name).unwrap();
        assert!(exe.len() > 1 << 20, "{a}: {} bytes", exe.len());
        assert_eq!(
            cgs_core::derived_cache::sha256_hex(&bytes),
            pin.sha256,
            "{a}"
        );
    }

    let Some(host) = host_uv_asset() else { return };
    let pin = uv_pin_for(UV_PINS, host).unwrap();
    let pyproject = "[project]\nname = \"halosight-env-tiny\"\nversion = \"0\"\ndescription = \"Bootstrap test group\"\nrequires-python = \"==3.12.*\"\ndependencies = [\n    \"colossus==1.4.0\",\n]\n\n[tool.halosight]\nselftest-imports = [\"colossus\"]\n";
    // Lock with a separately fetched copy, so the manager's root starts with no uv at all.
    let lockgen = dir.join("lockgen");
    std::fs::create_dir_all(&lockgen).unwrap();
    let bytes = download_capped(&pin.url).await.unwrap();
    let uv = install_uv_archive(&bytes, &pin, &lockgen, "lock").unwrap();
    std::fs::write(lockgen.join("pyproject.toml"), pyproject).unwrap();
    let out = std::process::Command::new(&uv)
        .args(["lock", "--python", "3.12", "--no-progress"])
        .current_dir(&lockgen)
        .env("UV_NO_CONFIG", "1")
        .env("UV_CACHE_DIR", dir.join("lockcache"))
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    let lock = std::fs::read_to_string(lockgen.join("uv.lock")).unwrap();

    let m = Arc::new(
        EnvsManager::new(
            Some(dir.join("root")),
            vec![GroupSpec::new("tiny", pyproject, &lock)],
        )
        .with_uv_bootstrap_only(Some(pin.clone()), None),
    );
    assert_eq!(m.find_uv(), None);
    let op = m
        .start("tiny", "install")
        .await
        .unwrap_or_else(|e| panic!("{e:?}"));
    let done = fake_uv_free_wait(&m, &op).await;
    let log = std::fs::read_to_string(m.op_log_path(&op).unwrap()).unwrap();
    assert_eq!(done["ok"], true, "{log}");
    assert!(log.contains("sha256 ok"), "{log}");
    let managed = m.find_uv().unwrap();
    assert!(managed.starts_with(
        m.root()
            .unwrap()
            .join("tools")
            .join("uv")
            .join(&pin.version)
    ));
    let ver = std::process::Command::new(&managed)
        .arg("--version")
        .output()
        .unwrap();
    assert!(String::from_utf8_lossy(&ver.stdout).contains(&pin.version));
    let g = m.status(false)["groups"][0].clone();
    assert_eq!(g["state"], "ready");
    assert_eq!(g["selftest"]["imports"]["colossus"], "ok");
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn parse_env_flag_recognizes_opt_in_values() {
    for raw in ["1", " 1 ", "true", "TRUE", "yes", "on"] {
        assert!(parse_env_flag(raw), "{raw:?} should enable shared mode");
    }
    for raw in ["", "0", "false", "no", "off", "2", "shared"] {
        assert!(!parse_env_flag(raw), "{raw:?} should keep private 0700 mode");
    }
    let default_mgr = EnvsManager::new(None, Vec::new());
    assert!(!default_mgr.is_shared());
    assert_eq!(default_mgr.status(false)["shared"], false);
    let shared_mgr = default_mgr.with_shared(true);
    assert!(shared_mgr.is_shared());
    assert_eq!(shared_mgr.status(false)["shared"], true);
}

#[cfg(unix)]
#[test]
fn default_private_mode_forces_0700_and_tightens_existing_0750_root() {
    use std::os::unix::fs::PermissionsExt;
    let dir = fake_uv::Tmp(crate::test_temp::unique_test_dir("envs-private-0700"));
    let root = dir.join("root");
    std::fs::create_dir_all(&root).unwrap();
    std::fs::set_permissions(&root, std::fs::Permissions::from_mode(0o750)).unwrap();

    let m = EnvsManager::new(Some(root.clone()), vec![mini()]);
    assert_eq!(m.ensure_root().unwrap(), root);
    assert_eq!(dir_mode(&root).unwrap() & 0o777, 0o700);

    std::fs::set_permissions(&root, std::fs::Permissions::from_mode(0o777)).unwrap();
    let err = m.ensure_root().unwrap_err();
    assert!(err.contains("world-writable"), "{err}");
    std::fs::set_permissions(&root, std::fs::Permissions::from_mode(0o700)).unwrap();
}

#[cfg(unix)]
#[tokio::test]
async fn shared_mode_uses_0750_and_preserves_setgid_2750() {
    use std::os::unix::fs::PermissionsExt;
    let (dir, uv) = fake_uv::setup("envs-shared-0750");
    let root = dir.join("root");
    let m = Arc::new(
        EnvsManager::new(Some(root.clone()), vec![mini()])
            .with_shared(true)
            .with_uv(uv)
            .with_net_check(NetCheck::Fixed(Ok(()))),
    );
    assert_eq!(m.status(false)["shared"], true);
    let op = m.start("mini", "install").await.unwrap();
    let done = fake_uv::wait_done(&m, &op).await;
    assert_eq!(done["ok"], true, "{done}");

    for p in [
        root.clone(),
        root.join("ops"),
        root.join("locks"),
        root.join("envs"),
        root.join("envs").join("mini"),
        m.current_dir("mini").unwrap(),
    ] {
        assert_eq!(
            dir_mode(&p).unwrap() & 0o777,
            0o750,
            "{} must be 0750",
            p.display()
        );
    }

    // Pre-existing SGID 2750 root must keep both group access and setgid bit.
    let sgid_root = dir.join("sgid-root");
    std::fs::create_dir_all(&sgid_root).unwrap();
    std::fs::set_permissions(&sgid_root, std::fs::Permissions::from_mode(0o2750)).unwrap();
    let m_sgid = EnvsManager::new(Some(sgid_root.clone()), vec![mini()]).with_shared(true);
    m_sgid.ensure_root().unwrap();
    assert_eq!(dir_mode(&sgid_root).unwrap() & 0o2777, 0o2750);

    // Pre-existing 0755 root tightens world access to 0750 while preserving group read/exec.
    let world_read_root = dir.join("world-read-root");
    std::fs::create_dir_all(&world_read_root).unwrap();
    std::fs::set_permissions(&world_read_root, std::fs::Permissions::from_mode(0o755)).unwrap();
    let m_wr = EnvsManager::new(Some(world_read_root.clone()), vec![mini()]).with_shared(true);
    m_wr.ensure_root().unwrap();
    assert_eq!(dir_mode(&world_read_root).unwrap() & 0o777, 0o750);
}

#[cfg(unix)]
#[test]
fn shared_mode_refuses_group_writable_and_world_writable_roots() {
    use std::os::unix::fs::PermissionsExt;
    let dir = fake_uv::Tmp(crate::test_temp::unique_test_dir("envs-shared-refuse"));

    for bad_mode in [0o770, 0o2770, 0o775] {
        let root = dir.join(format!("group-write-{bad_mode:o}"));
        std::fs::create_dir_all(&root).unwrap();
        std::fs::set_permissions(&root, std::fs::Permissions::from_mode(bad_mode)).unwrap();
        let m = EnvsManager::new(Some(root.clone()), vec![mini()]).with_shared(true);
        let err = m.ensure_root().unwrap_err();
        assert!(err.contains("group-writable"), "{bad_mode:o}: {err}");
        assert!(
            !root.join("ops").exists(),
            "refused root must not be mutated"
        );
    }

    let ww_root = dir.join("world-write");
    std::fs::create_dir_all(&ww_root).unwrap();
    std::fs::set_permissions(&ww_root, std::fs::Permissions::from_mode(0o777)).unwrap();
    let m = EnvsManager::new(Some(ww_root.clone()), vec![mini()]).with_shared(true);
    let err = m.ensure_root().unwrap_err();
    assert!(err.contains("world-writable"), "{err}");
    std::fs::set_permissions(&ww_root, std::fs::Permissions::from_mode(0o700)).unwrap();
}

#[cfg(unix)]
#[test]
fn find_uv_and_managed_python_refuse_unsafe_roots() {
    use std::os::unix::fs::PermissionsExt;
    if std::env::var_os("CGS_PYTHON").is_some() {
        return;
    }
    let dir = fake_uv::Tmp(crate::test_temp::unique_test_dir("envs-exec-guard"));
    let root = dir.join("root");
    let tools_uv = root.join("tools").join("uv").join("uv");
    std::fs::create_dir_all(tools_uv.parent().unwrap()).unwrap();
    std::fs::write(&tools_uv, "#!/bin/sh\nexit 0\n").unwrap();
    std::fs::set_permissions(&tools_uv, std::fs::Permissions::from_mode(0o755)).unwrap();

    let env_name = format!("{}-{}", lock_hash("a"), lock_hash("b"));
    let env_dir = root.join("envs").join("cgm").join(&env_name);
    let py = venv_python(&env_dir);
    std::fs::create_dir_all(py.parent().unwrap()).unwrap();
    std::fs::write(root.join("envs").join("cgm").join("current"), &env_name).unwrap();
    std::fs::write(&py, "#!/bin/sh\nexit 0\n").unwrap();
    std::fs::set_permissions(&py, std::fs::Permissions::from_mode(0o755)).unwrap();

    // Shared 0750 root is safe to read and execute from.
    std::fs::set_permissions(&root, std::fs::Permissions::from_mode(0o750)).unwrap();
    let safe_shared = EnvsManager::new(Some(root.clone()), Vec::new())
        .with_uv_bootstrap_only(None, None)
        .with_shared(true);
    assert_eq!(safe_shared.find_uv(), Some(tools_uv.clone()));
    assert_eq!(safe_shared.managed_python_for_group("cgm"), Some(py.clone()));

    // Group-writable shared root must not execute uv or python.
    std::fs::set_permissions(&root, std::fs::Permissions::from_mode(0o770)).unwrap();
    assert_eq!(safe_shared.find_uv(), None);
    assert_eq!(safe_shared.managed_python_for_group("cgm"), None);

    // World-writable root must never execute uv or python in either mode.
    std::fs::set_permissions(&root, std::fs::Permissions::from_mode(0o777)).unwrap();
    assert_eq!(safe_shared.find_uv(), None);
    assert_eq!(safe_shared.managed_python_for_group("cgm"), None);
    let private_mgr =
        EnvsManager::new(Some(root.clone()), Vec::new()).with_uv_bootstrap_only(None, None);
    assert_eq!(private_mgr.find_uv(), None);
    assert_eq!(private_mgr.managed_python_for_group("cgm"), None);

    std::fs::set_permissions(&root, std::fs::Permissions::from_mode(0o700)).unwrap();
}

#[test]
fn envs_status_etag_ignores_free_bytes_and_tracks_generation_and_sizes() {
    let base = json!({
        "root": "/tmp/envs",
        "shared": false,
        "python": PYTHON_VERSION,
        "free_bytes": 100_000_000u64,
        "groups": [{ "id": "mini", "state": "absent" }],
    });
    let fluctuated_disk = json!({
        "root": "/tmp/envs",
        "shared": false,
        "python": PYTHON_VERSION,
        "free_bytes": 99_991_808u64,
        "groups": [{ "id": "mini", "state": "absent" }],
    });
    let state_changed = json!({
        "root": "/tmp/envs",
        "shared": false,
        "python": PYTHON_VERSION,
        "free_bytes": 100_000_000u64,
        "groups": [{ "id": "mini", "state": "ready" }],
    });

    let etag_base = compute_envs_status_etag(0, false, &base);
    assert!(etag_base.starts_with("W/\""), "expected weak ETag: {etag_base}");
    assert_eq!(
        etag_base,
        compute_envs_status_etag(0, false, &fluctuated_disk),
        "live free_bytes drift must not bust weak ETag"
    );
    assert_ne!(
        etag_base,
        compute_envs_status_etag(1, false, &base),
        "generation bump must invalidate ETag"
    );
    assert_ne!(
        etag_base,
        compute_envs_status_etag(0, true, &base),
        "sizes=1 query must produce distinct ETag"
    );
    assert_ne!(
        etag_base,
        compute_envs_status_etag(0, false, &state_changed),
        "group state change must invalidate ETag"
    );
}

#[tokio::test]
async fn envs_status_route_etag_304_and_generation_invalidation() {
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    let app_dir = crate::test_temp::unique_test_dir("envs-etag-304");
    let root = app_dir.join("envs-root");
    std::fs::create_dir_all(&root).unwrap();
    let mgr = EnvsManager::new(Some(root), vec![mini()]);
    let state = AppState::new(app_dir.join("ui-nonexistent"), app_dir.join("cache"))
        .with_envs_manager(mgr);
    let app = crate::build_router(state.clone());

    let send = |uri: &str, inm: Option<&str>| {
        let mut b = axum::http::Request::builder().method("GET").uri(uri);
        if let Some(tag) = inm {
            b = b.header(axum::http::header::IF_NONE_MATCH, tag);
        }
        b.body(axum::body::Body::empty()).unwrap()
    };

    // 1. Initial GET /api/envs -> 200 OK + weak ETag + Cache-Control + x-cgs-cache: MISS
    let resp1 = app.clone().oneshot(send("/api/envs", None)).await.unwrap();
    assert_eq!(resp1.status(), StatusCode::OK);
    let etag1 = resp1
        .headers()
        .get(axum::http::header::ETAG)
        .and_then(|v| v.to_str().ok())
        .expect("GET /api/envs must return ETag")
        .to_string();
    assert!(etag1.starts_with("W/\""), "expected weak ETag: {etag1}");
    assert_eq!(
        resp1
            .headers()
            .get(axum::http::header::CACHE_CONTROL)
            .and_then(|v| v.to_str().ok()),
        Some("private, no-cache")
    );
    assert_eq!(
        resp1
            .headers()
            .get("x-cgs-cache")
            .and_then(|v| v.to_str().ok()),
        Some("MISS")
    );
    let body1 = resp1.into_body().collect().await.unwrap().to_bytes();
    let json1: Value = serde_json::from_slice(&body1).unwrap();
    assert_eq!(json1["min_host_python"], "3.10");
    assert_eq!(json1["groups"].as_array().unwrap().len(), 1);
    assert_eq!(json1["groups"][0]["python_version"], "3.12");
    assert_eq!(json1["groups"][0]["preflight"]["group"], "mini");

    // 2. Repeat GET /api/envs with matching If-None-Match -> 304 Not Modified + empty body
    let resp2 = app
        .clone()
        .oneshot(send("/api/envs", Some(&etag1)))
        .await
        .unwrap();
    assert_eq!(resp2.status(), StatusCode::NOT_MODIFIED);
    assert_eq!(
        resp2
            .headers()
            .get(axum::http::header::ETAG)
            .and_then(|v| v.to_str().ok()),
        Some(etag1.as_str())
    );
    assert_eq!(
        resp2
            .headers()
            .get(axum::http::header::CACHE_CONTROL)
            .and_then(|v| v.to_str().ok()),
        Some("private, no-cache")
    );
    assert_eq!(
        resp2
            .headers()
            .get("x-cgs-cache")
            .and_then(|v| v.to_str().ok()),
        Some("HIT")
    );
    let body2 = resp2.into_body().collect().await.unwrap().to_bytes();
    assert!(body2.is_empty(), "304 Not Modified must have an empty body");

    // 3. RFC 9110 weak comparison: strong-form quoted tag also matches weak ETag
    let strong_form = etag1.strip_prefix("W/").unwrap();
    let resp3 = app
        .clone()
        .oneshot(send("/api/envs", Some(strong_form)))
        .await
        .unwrap();
    assert_eq!(resp3.status(), StatusCode::NOT_MODIFIED);

    // 4. Stale ETag -> 200 OK
    let resp4 = app
        .clone()
        .oneshot(send("/api/envs", Some("W/\"stale00000000000000000000000000\"")))
        .await
        .unwrap();
    assert_eq!(resp4.status(), StatusCode::OK);

    // 5. GET /api/envs?sizes=1 with sizes=0 ETag -> 200 OK with distinct ETag, then 304
    let resp_sizes = app
        .clone()
        .oneshot(send("/api/envs?sizes=1", Some(&etag1)))
        .await
        .unwrap();
    assert_eq!(resp_sizes.status(), StatusCode::OK);
    let etag_sizes = resp_sizes
        .headers()
        .get(axum::http::header::ETAG)
        .and_then(|v| v.to_str().ok())
        .unwrap()
        .to_string();
    assert_ne!(etag_sizes, etag1);
    let resp_sizes_304 = app
        .clone()
        .oneshot(send("/api/envs?sizes=1", Some(&etag_sizes)))
        .await
        .unwrap();
    assert_eq!(resp_sizes_304.status(), StatusCode::NOT_MODIFIED);

    // 6. EnvsManager::bump_generation() immediately invalidates previous ETag
    state.envs.bump_generation();
    let resp_after_bump = app
        .clone()
        .oneshot(send("/api/envs", Some(&etag1)))
        .await
        .unwrap();
    assert_eq!(resp_after_bump.status(), StatusCode::OK);
    let etag2 = resp_after_bump
        .headers()
        .get(axum::http::header::ETAG)
        .and_then(|v| v.to_str().ok())
        .unwrap()
        .to_string();
    assert_ne!(etag2, etag1, "generation bump must produce a new ETag");

    // 7. New ETag hits 304 Not Modified
    let resp_after_bump_304 = app
        .oneshot(send("/api/envs", Some(&etag2)))
        .await
        .unwrap();
    assert_eq!(resp_after_bump_304.status(), StatusCode::NOT_MODIFIED);
}

#[test]
fn only_the_cigale_lock_needs_git_lfs() {
    let cigale = std::fs::read_to_string(
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../toolkits/envs/cigale/uv.lock"),
    )
    .expect("cigale lock");
    assert!(GroupSpec::new("cigale", "", &cigale).needs_git_lfs());
    assert!(!GroupSpec::new("mini", "", MINI_LOCK).needs_git_lfs());
    assert!(GIT_LFS_MISSING_MSG.contains("git lfs install"));
}

#[test]
fn per_group_python_version_resolution_and_plan() {
    let default_spec = mini();
    assert_eq!(default_spec.python_version(), "3.12");

    let py311_req = GroupSpec::new(
        "legacy-compat",
        "[project]\nname = \"halosight-env-legacy-compat\"\nrequires-python = \"==3.11.*\"\n",
        MINI_LOCK,
    );
    assert_eq!(py311_req.python_version(), "3.11");

    let py313_override = GroupSpec::new(
        "bleeding",
        "[project]\nname = \"halosight-env-bleeding\"\nrequires-python = \"==3.12.*\"\n\n[tool.halosight]\npython-version = \"3.13\"\n",
        MINI_LOCK,
    );
    assert_eq!(py313_override.python_version(), "3.13");

    let explicit = mini().with_python_version("3.11");
    assert_eq!(explicit.python_version(), "3.11");

    // Lock download estimate adapts to the group's target Python (cp313 wheel on x86_64 linux is 999 bytes).
    if cfg!(all(target_os = "linux", target_arch = "x86_64")) {
        let pkgs_313 = parse_lock_for_python(MINI_LOCK, "3.13");
        assert_eq!(pkgs_313[0].download_bytes, 999);
    }

    let root = PathBuf::from("/managed/root");
    let m = EnvsManager::new(Some(root.clone()), vec![py313_override.clone()]);
    let env_dir = root.join("envs/bleeding/0123456789abcdef-0123456789abcdef");
    let steps = m.plan_for_group(&py313_override, Path::new("/opt/uv"), &env_dir);
    let install_args: Vec<String> = steps[0]
        .args
        .iter()
        .map(|a| a.to_string_lossy().to_string())
        .collect();
    assert!(install_args.contains(&"3.13".to_string()), "{install_args:?}");
    let sync_args: Vec<String> = steps[1]
        .args
        .iter()
        .map(|a| a.to_string_lossy().to_string())
        .collect();
    assert!(sync_args.contains(&"3.13".to_string()), "{sync_args:?}");

    let status = m.status(false);
    assert_eq!(status["min_host_python"], "3.10");
    assert_eq!(status["groups"][0]["python_version"], "3.13");
    assert_eq!(status["groups"][0]["preflight"]["python_version"], "3.13");
}

#[test]
fn host_python_fallback_enforces_min_version_and_rejects_3_9_6() {
    assert_eq!(MIN_HOST_PYTHON, (3, 10));

    let err_396 = validate_host_python_version("/usr/bin/python3", "3.9.6")
        .expect_err("Python 3.9.6 must be refused");
    assert!(err_396.contains("3.9.6"), "{err_396}");
    assert!(err_396.contains("3.10+"), "{err_396}");
    assert!(err_396.contains("uv"), "{err_396}");

    let err_3918 = validate_host_python_version("python3", "Python 3.9.18")
        .expect_err("Python 3.9.18 must be refused");
    assert!(err_3918.contains("3.9.18"), "{err_3918}");

    assert!(validate_host_python_version("python3", "3.8.10").is_err());
    assert!(validate_host_python_version("python3", "not-a-version").is_err());

    assert_eq!(validate_host_python_version("python3", "3.10.0"), Ok((3, 10)));
    assert_eq!(
        validate_host_python_version("python3", "Python 3.12.4"),
        Ok((3, 12))
    );
    assert_eq!(validate_host_python_version("python3", "3.13.1"), Ok((3, 13)));

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let dir = fake_uv::Tmp(crate::test_temp::unique_test_dir("envs-host-py-probe"));
        std::fs::create_dir_all(&*dir).unwrap();
        let py_396 = dir.join("fake_py_396.sh");
        std::fs::write(&py_396, "#!/bin/sh\necho '3.9.6'\n").unwrap();
        std::fs::set_permissions(&py_396, std::fs::Permissions::from_mode(0o755)).unwrap();
        let res_396 = probe_host_python(py_396.to_str().unwrap());
        assert!(!res_396.ok);
        assert_eq!(res_396.version.as_deref(), Some("3.9.6"), "{res_396:?}");
        assert!(res_396.diagnostic.as_deref().unwrap().contains("3.9.6"));

        let py_312 = dir.join("fake_py_312.sh");
        std::fs::write(&py_312, "#!/bin/sh\necho '3.12.8'\n").unwrap();
        std::fs::set_permissions(&py_312, std::fs::Permissions::from_mode(0o755)).unwrap();
        let res_312 = probe_host_python(py_312.to_str().unwrap());
        assert!(res_312.ok, "{res_312:?}");
        assert_eq!(res_312.version.as_deref(), Some("3.12.8"));
        assert!(res_312.diagnostic.is_none());
    }
}

#[test]
fn preflight_group_install_checks_uv_git_git_lfs_and_disk_space() {
    let cigale_lock = std::fs::read_to_string(
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../toolkits/envs/cigale/uv.lock"),
    )
    .expect("cigale lock");
    let cigale = GroupSpec::new("cigale", "[project]\nname = \"halosight-env-cigale\"\nrequires-python = \"==3.12.*\"\n", &cigale_lock);

    // 1. All green with auto-bootstrap uv
    let ok_probe = PreflightProbe {
        os: HostOs::Linux,
        uv_found: false,
        uv_bootstrap_version: Some("0.12.19".to_string()),
        git_available: true,
        git_lfs_available: true,
        free_bytes: Some(50 * 1024 * 1024 * 1024),
    };
    let ok_report = preflight_group_install_with_probe(&cigale, &ok_probe);
    assert!(ok_report.ok, "{ok_report:?}");
    assert!(ok_report.uv_auto_bootstrap);
    assert!(!ok_report.uv_available);
    assert!(ok_report.needs_git);
    assert!(ok_report.needs_git_lfs);
    assert!(ok_report.blocking_reason.is_none());
    assert!(ok_report.blocking_http_error().is_none());

    // 2. Missing git-lfs for cigale -> FAILED_DEPENDENCY with OS hint
    let no_lfs = preflight_group_install_with_probe(
        &cigale,
        &PreflightProbe {
            git_lfs_available: false,
            ..ok_probe.clone()
        },
    );
    assert!(!no_lfs.ok);
    assert!(!no_lfs.git_lfs_available);
    let (code, msg) = no_lfs.blocking_http_error().unwrap();
    assert_eq!(code, StatusCode::FAILED_DEPENDENCY);
    assert!(msg.contains("git-lfs"), "{msg}");
    assert!(msg.contains("git lfs install"), "{msg}");

    // 3. Missing git for git-backed group -> FAILED_DEPENDENCY
    let no_git = preflight_group_install_with_probe(
        &mini(),
        &PreflightProbe {
            git_available: false,
            ..ok_probe.clone()
        },
    );
    assert!(!no_git.ok);
    let (code, msg) = no_git.blocking_http_error().unwrap();
    assert_eq!(code, StatusCode::FAILED_DEPENDENCY);
    assert!(msg.contains("git"), "{msg}");

    // 4. Insufficient disk space -> INSUFFICIENT_STORAGE
    let low_disk = preflight_group_install_with_probe(
        &mini(),
        &PreflightProbe {
            free_bytes: Some(64),
            ..ok_probe.clone()
        },
    );
    assert!(!low_disk.ok);
    assert!(!low_disk.disk_ok);
    let (code, msg) = low_disk.blocking_http_error().unwrap();
    assert_eq!(code, StatusCode::INSUFFICIENT_STORAGE);
    assert!(msg.contains("Not enough disk space"), "{msg}");

    // 5. Missing uv without bootstrap -> CONFLICT
    let no_uv = preflight_group_install_with_probe(
        &mini(),
        &PreflightProbe {
            uv_found: false,
            uv_bootstrap_version: None,
            ..ok_probe
        },
    );
    assert!(!no_uv.ok);
    let (code, msg) = no_uv.blocking_http_error().unwrap();
    assert_eq!(code, StatusCode::CONFLICT);
    assert!(msg.contains("uv was not found"), "{msg}");

    // 6. EnvsManager::preflight_group_install handles unknown vs known group
    let m = EnvsManager::new(None, vec![mini()]);
    assert_eq!(
        m.preflight_group_install("unknown").unwrap_err().0,
        StatusCode::NOT_FOUND
    );
    let mgr_report = m.preflight_group_install("mini").unwrap();
    assert_eq!(mgr_report.group, "mini");
    assert_eq!(mgr_report.python_version, "3.12");
}

#[test]
fn preflight_os_install_hints_cover_macos_linux_and_windows() {
    assert!(uv_install_hint(HostOs::Macos).contains("brew install uv"));
    assert!(uv_install_hint(HostOs::Linux).contains("astral.sh/uv/install.sh"));
    assert!(uv_install_hint(HostOs::Windows).contains("winget install"));

    assert!(git_install_hint(HostOs::Macos).contains("xcode-select"));
    assert!(git_install_hint(HostOs::Linux).contains("apt install git"));
    assert!(git_install_hint(HostOs::Windows).contains("Git.Git"));

    assert!(git_lfs_install_hint(HostOs::Macos).contains("brew install git-lfs"));
    assert!(git_lfs_install_hint(HostOs::Linux).contains("apt install git-lfs"));
    assert!(git_lfs_install_hint(HostOs::Windows).contains("GitHub.GitLFS"));

    assert!(disk_space_hint(HostOs::Macos, 512).contains("Library/Application Support/HaloSight"));
    assert!(disk_space_hint(HostOs::Linux, 512).contains("XDG_DATA_HOME"));
    assert!(disk_space_hint(HostOs::Windows, 512).contains("LOCALAPPDATA"));

    let cigale_lock = std::fs::read_to_string(
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../toolkits/envs/cigale/uv.lock"),
    )
    .expect("cigale lock");
    let cigale = GroupSpec::new("cigale", "", &cigale_lock);
    for (os, needle) in [
        (HostOs::Macos, "brew install"),
        (HostOs::Linux, "sudo apt install"),
        (HostOs::Windows, "winget install"),
    ] {
        let rep = preflight_group_install_with_probe(
            &cigale,
            &PreflightProbe {
                os,
                uv_found: false,
                uv_bootstrap_version: None,
                git_available: false,
                git_lfs_available: false,
                free_bytes: Some(10),
            },
        );
        assert!(!rep.ok);
        assert_eq!(rep.install_hints.len(), 4);
        assert!(
            rep.install_hints.iter().any(|h| h.contains(needle)),
            "os={os:?} hints={:?}",
            rep.install_hints
        );
    }
}

#[test]
fn selftest_py_works_without_tomllib_for_python_3_10() {
    let py = ["python3", "python"]
        .into_iter()
        .find(|bin| {
            std::process::Command::new(bin)
                .arg("--version")
                .output()
                .is_ok_and(|o| o.status.success())
        });
    let Some(py) = py else {
        return;
    };
    let dir = crate::test_temp::TestTempDir::new("envs-selftest-py310");
    let pyproject = dir.path().join("pyproject.toml");
    let out_json = dir.path().join("selftest.json");
    std::fs::write(
        &pyproject,
        "[project]\nname = \"halosight-env-py310\"\nrequires-python = \"==3.10.*\"\n\n\
         [tool.halosight]\npython-version = \"3.10\"\n\
         selftest-imports = [\n  \"json\", # core\n  \"math\",\n]\n",
    )
    .unwrap();
    // Block tomllib/tomli in sys.modules so we exercise the Python 3.10 pure-stdlib fallback.
    let runner = format!(
        "import sys; sys.modules['tomllib'] = None; sys.modules['tomli'] = None; sys.argv = ['selftest', sys.argv[1], sys.argv[2]]\n{SELFTEST_PY}"
    );
    let out = std::process::Command::new(py)
        .args(["-I", "-c", &runner])
        .arg(&pyproject)
        .arg(&out_json)
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "selftest fallback failed: stdout={} stderr={}",
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr)
    );
    let parsed: Value = serde_json::from_slice(&std::fs::read(&out_json).unwrap()).unwrap();
    assert_eq!(parsed["ok"], true);
    assert_eq!(parsed["imports"]["json"], "ok");
    assert_eq!(parsed["imports"]["math"], "ok");
}

#[cfg(unix)]
#[tokio::test]
async fn group_status_detects_python_version_change_with_unchanged_lock() {
    let (dir, uv) = fake_uv::setup("envs-py-ver-update");
    let py312_pyproject = "[project]\nname = \"halosight-env-mini\"\nversion = \"0\"\ndescription = \"Test group\"\nrequires-python = \">=3.10\"\ndependencies = [\n    \"numpy\",\n    \"pyigm @ git+https://github.com/pyigm/pyigm@fef47716146bdafbf073c43603a5e24511ff3e38\",\n]\n\n[tool.halosight]\npython-version = \"3.12\"\nselftest-imports = [\"numpy\"]\n";
    let py313_pyproject = py312_pyproject.replace("python-version = \"3.12\"", "python-version = \"3.13\"");

    let spec312 = GroupSpec::new("mini", py312_pyproject, MINI_LOCK);
    let m1 = fake_uv::manager(&dir, &uv, spec312);
    let op = m1.start("mini", "install").await.unwrap();
    assert_eq!(fake_uv::wait_done(&m1, &op).await["ok"], true);
    assert_eq!(fake_uv::state(&m1), "ready");
    let first_dir = m1.current_dir("mini").unwrap();

    // Same universal uv.lock, only [tool.halosight].python-version changed 3.12 -> 3.13.
    let spec313 = GroupSpec::new("mini", &py313_pyproject, MINI_LOCK);
    let m2 = fake_uv::manager(&dir, &uv, spec313);
    let g = m2.status(false)["groups"][0].clone();
    assert_eq!(g["state"], "update-available");
    assert_eq!(g["python_version"], "3.13");
    assert_eq!(g["installed_python_version"], "3.12");
    assert_eq!(
        g["changes"][0],
        json!({ "name": "python", "from": "3.12", "to": "3.13" })
    );

    let op2 = m2.start("mini", "update").await.unwrap();
    assert_eq!(fake_uv::wait_done(&m2, &op2).await["ok"], true);
    let g_after = m2.status(false)["groups"][0].clone();
    assert_eq!(g_after["state"], "ready");
    assert_eq!(g_after["installed_python_version"], "3.13");
    assert_ne!(m2.current_dir("mini").unwrap(), first_dir);
}

#[test]
fn cached_managed_python_checks_exact_minor_version() {
    let dir = crate::test_temp::TestTempDir::new("envs-py-cache-check");
    let py_root = dir.path().join("python");
    std::fs::create_dir_all(py_root.join("bin")).unwrap();
    std::fs::create_dir_all(py_root.join("cpython-3.12.8-linux-x86_64-gnu")).unwrap();

    assert!(has_cached_managed_python(dir.path(), "3.12"));
    assert!(!has_cached_managed_python(dir.path(), "3.13"));
    assert!(!has_cached_managed_python(dir.path(), "3.10"));
    assert!(!has_cached_managed_python(dir.path(), "3.1"));
}

#[test]
fn etag_ignores_low_disk_blocking_reason_fluctuations() {
    let big_lock = MINI_LOCK.replace("size = 11", "size = 20971520");
    let big_spec = GroupSpec::new("mini", MINI_PYPROJECT, &big_lock);
    let make_low_disk = |free_mb: u64| {
        let free_bytes = free_mb << 20;
        let report = preflight_group_install_with_probe(
            &big_spec,
            &PreflightProbe {
                os: HostOs::Linux,
                uv_found: true,
                uv_bootstrap_version: None,
                git_available: true,
                git_lfs_available: true,
                free_bytes: Some(free_bytes),
            },
        );
        assert!(!report.ok);
        assert!(!report.disk_ok);
        assert!(
            report
                .blocking_reason
                .as_deref()
                .is_some_and(|r| r.contains(&format!("{free_mb} MB free"))),
            "{:?}",
            report.blocking_reason
        );
        json!({
            "root": "/tmp/envs",
            "shared": false,
            "python": PYTHON_VERSION,
            "free_bytes": free_bytes,
            "groups": [{ "id": "mini", "state": "absent", "preflight": report }],
        })
    };

    let etag_10mb = compute_envs_status_etag(0, false, &make_low_disk(10));
    let etag_11mb = compute_envs_status_etag(0, false, &make_low_disk(11));
    assert_eq!(
        etag_10mb, etag_11mb,
        "1 MB low-disk fluctuation must not bust ETag"
    );

    // Flipping disk_ok to true must bust the ETag.
    let ok_report = preflight_group_install_with_probe(
        &big_spec,
        &PreflightProbe {
            os: HostOs::Linux,
            uv_found: true,
            uv_bootstrap_version: None,
            git_available: true,
            git_lfs_available: true,
            free_bytes: Some(100u64 << 30),
        },
    );
    let ok_payload = json!({
        "root": "/tmp/envs",
        "shared": false,
        "python": PYTHON_VERSION,
        "free_bytes": 100u64 << 30,
        "groups": [{ "id": "mini", "state": "absent", "preflight": ok_report }],
    });
    assert_ne!(etag_10mb, compute_envs_status_etag(0, false, &ok_payload));
}

#[test]
fn group_python_resolution_and_validation_edges() {
    // requires-python outside [project] must be ignored.
    let outside_project = "[tool.other]\nrequires-python = \"==3.10.*\"\n\n[project]\nname = \"halosight-env-mini\"\n";
    assert_eq!(resolve_group_python_version(outside_project), "3.12");

    // < 3.10 or malformed values must error in strict parser and reject in try_with_python_version.
    assert!(try_resolve_group_python_version(
        "[project]\nrequires-python = \"==3.9.*\"\n"
    )
    .is_err());
    assert!(try_resolve_group_python_version(
        "[tool.halosight]\npython-version = \"3.9\"\n"
    )
    .is_err());
    assert!(try_resolve_group_python_version(
        "[tool.halosight]\npython-version = \"not-a-ver\"\n"
    )
    .is_err());

    assert!(mini().try_with_python_version("3.9").is_err());
    assert!(mini().try_with_python_version("bogus").is_err());
    assert_eq!(mini().with_python_version("3.9").python_version(), "3.12");
    assert_eq!(mini().with_python_version("bogus").python_version(), "3.12");
    assert_eq!(mini().with_python_version("3.10").python_version(), "3.10");

    // Explicit CGS_PYTHON diagnostic does not mislabel itself as a fallback.
    let explicit_err = validate_host_python_version_for_source(
        "/opt/py39/bin/python",
        "3.9.18",
        HostPythonSource::ExplicitCgsPython,
    )
    .unwrap_err();
    assert!(explicit_err.contains("CGS_PYTHON"), "{explicit_err}");
    assert!(!explicit_err.contains("fallback"), "{explicit_err}");
}

#[tokio::test]
async fn group_and_action_injection_traversal_and_oversize_are_rejected_cleanly() {
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    for valid in ["cgm", "sed", "dyn", "jax", "ppxf", "radex", "cigale", "legacy-compat", "my_env"] {
        assert!(is_safe_group_id(valid), "rejected valid group {valid:?}");
    }
    let long_id = "a".repeat(65);
    for bad in [
        "",
        "..",
        "../cgm",
        "cgm/sub",
        "cgm\\sub",
        "cgm;id",
        "$(whoami)",
        "`id`",
        "cgm\n",
        "cgm\0",
        "-rf",
        ".hidden",
        long_id.as_str(),
    ] {
        assert!(!is_safe_group_id(bad), "accepted unsafe group {bad:?}");
    }

    // Even if a caller somehow registers an unsafe GroupSpec, manager methods refuse it.
    let tmp = crate::test_temp::TestTempDir::new("envs-unsafe-group-hardening");
    let bad_spec = GroupSpec::new("../escape", MINI_PYPROJECT, MINI_LOCK);
    let mgr = Arc::new(EnvsManager::new(Some(tmp.path().join("root")), vec![mini(), bad_spec]));
    assert!(mgr.group("../escape").is_none());
    assert!(mgr.group_dir("../escape").is_none());
    assert!(mgr.lock_path("../escape").is_none());
    assert_eq!(mgr.start("../escape", "install").await.unwrap_err().0, StatusCode::NOT_FOUND);
    assert_eq!(mgr.remove("../escape").unwrap_err().0, StatusCode::NOT_FOUND);
    assert_eq!(
        mgr.preflight_group_install("../escape").unwrap_err().0,
        StatusCode::NOT_FOUND
    );

    let state = AppState::new(tmp.path().join("ui-nonexistent"), tmp.path().join("cache"))
        .with_envs_manager(EnvsManager::new(
            Some(tmp.path().join("root")),
            vec![mini(), GroupSpec::new("../escape", MINI_PYPROJECT, MINI_LOCK)],
        ))
        .with_terminal_enabled(true);
    let app = crate::build_router(state);

    let big_ctrl = format!("{}x\x07\n{}", "g".repeat(200), "y".repeat(200));
    for uri in [
        "/api/envs/..%2F..%2Fetc/install".to_string(),
        "/api/envs/..%2F..%2Ftmp/remove".to_string(),
        "/api/envs/cgm%3Brm%20-rf%20%2F/install".to_string(),
        "/api/envs/$(id)/install".to_string(),
        "/api/envs/unknown_group/install".to_string(),
        format!("/api/envs/{}/install", big_ctrl.replace('\n', "%0A").replace('\x07', "%07")),
        format!("/api/envs/mini/{}", big_ctrl.replace('\n', "%0A").replace('\x07', "%07")),
        "/api/envs/ops/..%2F..%2Fetc/cancel".to_string(),
        "/api/envs/ops/not-hex-id/cancel".to_string(),
    ] {
        let resp = app
            .clone()
            .oneshot(
                axum::http::Request::builder()
                    .method("POST")
                    .uri(&uri)
                    .body(axum::body::Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        let code = resp.status();
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        assert!(code.is_client_error(), "uri={uri} status={code}");
        let val: Value = serde_json::from_slice(&bytes)
            .unwrap_or_else(|e| panic!("expected JSON 4xx for {uri}: {e}"));
        let err = val.get("error").and_then(Value::as_str).expect("error string");
        assert!(err.len() <= 256, "oversize error for {uri}: len={}", err.len());
        assert!(!err.chars().any(char::is_control), "control char in {err:?}");
    }
}

#[tokio::test]
async fn corrupt_and_empty_env_metadata_json_never_panics() {
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    let tmp = crate::test_temp::TestTempDir::new("envs-corrupt-json");
    let root = tmp.path().join("root");
    let env_name = format!("{}-{}", lock_hash("a"), lock_hash("b"));
    let gdir = root.join("envs").join("mini");
    let env_dir = gdir.join(&env_name);
    std::fs::create_dir_all(venv_python(&env_dir).parent().unwrap()).unwrap();
    std::fs::create_dir_all(env_dir.join("project")).unwrap();
    std::fs::write(venv_python(&env_dir), "").unwrap();
    std::fs::write(gdir.join("current"), &env_name).unwrap();
    std::fs::write(env_dir.join("project").join("uv.lock"), MINI_LOCK).unwrap();
    // Corrupt and empty metadata files must degrade to null/fallback without panicking.
    std::fs::write(env_dir.join("selftest.json"), b"{corrupt").unwrap();
    std::fs::write(env_dir.join("size.json"), b"").unwrap();
    std::fs::write(gdir.join("last_error.json"), b"not-json").unwrap();

    let mgr = EnvsManager::new(Some(root.clone()), vec![mini()]);
    let status = mgr.status(true);
    let g = &status["groups"][0];
    assert_eq!(g["id"], "mini");
    assert!(g["selftest"].is_null());
    assert!(g["size_bytes"].is_null());
    assert!(g["last_error"].is_null());

    // Corrupt and empty lines in an op log stream cleanly via GET /api/envs/ops/{op}/events.
    let op_id = "0123456789abcdef";
    let ops_dir = root.join("ops");
    std::fs::create_dir_all(&ops_dir).unwrap();
    std::fs::write(
        ops_dir.join(format!("{op_id}.ndjson")),
        b"\n{bad json\n{\"t\":\"done\",\"ok\":true}\n",
    )
    .unwrap();
    let state = AppState::new(tmp.path().join("ui-nonexistent"), tmp.path().join("cache"))
        .with_envs_manager(mgr);
    let resp = crate::build_router(state)
        .oneshot(
            axum::http::Request::builder()
                .uri(format!("/api/envs/ops/{op_id}/events"))
                .body(axum::body::Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let body = resp.into_body().collect().await.unwrap().to_bytes();
    let text = String::from_utf8_lossy(&body);
    assert!(text.contains("\"t\":\"done\""), "{text}");
}
