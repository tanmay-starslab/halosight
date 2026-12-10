//! Cross-path ingest parity tests comparing pure-Rust (`universal_import` / `io::schema`)
//! against the Python HDF5 bridge (`scripts/hdf5_mmap_bridge.py`) on identical inputs.

use cgs_core::io::schema::SimCodeKind;
use cgs_core::universal_import::{
    convert_to_gas_snapshot, detect_dataset_format, parse_gadget_swift_json, DatasetFormat,
    SchemaMapping, UnitConversionSpec,
};
use cgs_core::{load_hdf5_subvolume, SubvolumeFilter};
use std::process::Command;

fn python_exe() -> String {
    std::env::var("CGS_PYTHON").unwrap_or_else(|_| "python3".into())
}

fn run_python_script(code: &str, args: &[&str]) -> Option<std::process::Output> {
    let mut cmd = Command::new(python_exe());
    cmd.arg("-c").arg(code);
    for a in args {
        cmd.arg(a);
    }
    match cmd.output() {
        Ok(o) if o.status.success() => Some(o),
        other => {
            let why = match other {
                Ok(o) => String::from_utf8_lossy(&o.stderr).into_owned(),
                Err(e) => e.to_string(),
            };
            assert!(
                std::env::var_os("CGS_REQUIRE_H5").is_none(),
                "CGS_REQUIRE_H5 is set but Python HDF5 parity helper failed: {why}"
            );
            eprintln!("skipping cross-path HDF5 parity test (needs python3 + numpy + h5py): {why}");
            None
        }
    }
}

#[test]
fn test_eagle_vs_swift_and_git_commit_schema_parity() {
    // Classic EAGLE has Units + Cosmology + singular SmoothingLength + ElementAbundance:
    // must classify as Eagle, NOT Swift.
    assert_eq!(
        SimCodeKind::detect_from_hdf5_schema(
            &[
                "Coordinates",
                "Density",
                "InternalEnergy",
                "Mass",
                "SmoothingLength",
                "SmoothedMetallicity",
                "SmoothedElementAbundance/Carbon",
            ],
            &["Header", "Units", "Cosmology", "Constants", "PartType0"],
            &["BoxSize", "Redshift", "HubbleParam"],
        ),
        SimCodeKind::Eagle
    );

    // SWIFT has Units + Cosmology + plural SmoothingLengths (or InternalEnergies / MetalMassFractions):
    assert_eq!(
        SimCodeKind::detect_from_hdf5_schema(
            &[
                "Coordinates",
                "Densities",
                "InternalEnergies",
                "Masses",
                "SmoothingLengths",
                "SmoothedElementMassFractions",
            ],
            &["Header", "Units", "Cosmology", "HydroScheme", "PartType0"],
            &["BoxSize", "Redshift"],
        ),
        SimCodeKind::Swift
    );

    // Gadget-4 with Git_commit and without SmoothingLength must classify as Gadget4, NOT ArepoTng.
    assert_eq!(
        SimCodeKind::detect_from_hdf5_schema(
            &["Coordinates", "Density", "InternalEnergy", "Masses"],
            &["Header", "Parameters", "PartType0"],
            &["BoxSize", "Git_commit", "HubbleParam"],
        ),
        SimCodeKind::Gadget4
    );

    // Athena++, RAMSES, and Enzo with Git_commit must NOT be hijacked by ArepoTng.
    assert_eq!(
        SimCodeKind::detect_from_hdf5_schema(
            &["rho", "press"],
            &["MeshBlock"],
            &[
                "Git_commit",
                "RootGridX1",
                "RootGridSize",
                "MeshBlockSize",
                "DatasetNames",
                "VariableNames",
            ],
        ),
        SimCodeKind::AthenaGrid
    );
    assert_eq!(
        SimCodeKind::detect_from_hdf5_schema(
            &["Coordinates", "Density"],
            &["Header", "hydro"],
            &["Git_commit"],
        ),
        SimCodeKind::RamsesAmr
    );
    assert_eq!(
        SimCodeKind::detect_from_hdf5_schema(
            &[],
            &["Grid00000001"],
            &["Git_commit"],
        ),
        SimCodeKind::EnzoGrid
    );

    // DatasetFormat::from_id("eagle") uses Gadget4Arepo (Gadget-h scaling), not SwiftHdf5.
    assert_eq!(DatasetFormat::from_id("eagle"), Some(DatasetFormat::Gadget4Arepo));
    assert_eq!(DatasetFormat::from_id("swift_eagle"), Some(DatasetFormat::SwiftHdf5));
}

#[test]
fn test_universal_import_missing_xhi_leaves_zero_for_cloudy_ie() {
    let payload = serde_json::json!({
        "sim_code": "EAGLE",
        "Header": {
            "Redshift": 0.5,
            "HubbleParam": 0.6777,
            "Omega0": 0.307,
            "OmegaLambda": 0.693,
            "ComovingIntegrationOn": 1,
            "BoxSize": 1000.0
        },
        "Units": {
            "UnitLength_in_cm": 3.085_677_581_491_367e21,
            "UnitMass_in_g": 1.988_409_870_698_051e43,
            "UnitVelocity_in_cm_per_s": 1.0e5
        },
        "Cosmology": {
            "Omega_m": 0.307,
            "Omega_lambda": 0.693,
            "h": 0.6777
        },
        "PartType0": {
            "Coordinates": [[100.0, 100.0, 100.0], [110.0, 100.0, 100.0]],
            "Velocities": [[10.0, 0.0, 0.0], [-10.0, 0.0, 0.0]],
            "Density": [1.0e-5, 5.0e-6],
            "Temperature": [1.0e4, 2.0e5],
            "Masses": [1.0e-5, 1.0e-5],
            "SmoothingLength": [2.0, 2.0],
            "SmoothedMetallicity": [0.0127, 0.00635]
        }
    });
    let json_text = payload.to_string();
    let det = detect_dataset_format(Some("eagle_snap_028.json"), json_text.as_bytes());
    assert_eq!(
        det.format,
        DatasetFormat::Gadget4Arepo,
        "classic EAGLE JSON with Units+Cosmology must not be misclassified as SWIFT"
    );

    let raw = parse_gadget_swift_json(&json_text, "eagle_snap_028.json").expect("parse EAGLE JSON");
    assert_eq!(raw.detection.format, DatasetFormat::Gadget4Arepo);
    assert!(
        raw.inferred_units.little_h_scaling,
        "classic EAGLE must keep little_h_scaling=true"
    );

    let mapping = SchemaMapping {
        x: Some("PartType0/Coordinates[x]".into()),
        y: Some("PartType0/Coordinates[y]".into()),
        z: Some("PartType0/Coordinates[z]".into()),
        vx: Some("PartType0/Velocities[x]".into()),
        vy: Some("PartType0/Velocities[y]".into()),
        vz: Some("PartType0/Velocities[z]".into()),
        density: Some("PartType0/Density".into()),
        temperature: Some("PartType0/Temperature".into()),
        mass: Some("PartType0/Masses".into()),
        metallicity: Some("PartType0/SmoothedMetallicity".into()),
        hsml: Some("PartType0/SmoothingLength".into()),
        x_hi: None,
        ..Default::default()
    };
    let (snap, _diag) =
        convert_to_gas_snapshot(&raw, &mapping, &raw.inferred_units, Some("eagle_test"))
            .expect("convert EAGLE");

    for i in 0..snap.len() {
        assert_eq!(snap.x_hi[i], 0.0, "missing x_HI must stay 0.0");
        assert_eq!(
            snap.snapshot_x_hi(i),
            None,
            "missing x_HI must delegate to CLOUDY IE rather than synthetic CIE"
        );
    }
}

#[test]
fn test_rust_vs_python_swift_and_eagle_ingest_parity() {
    let tmp_dir = std::env::temp_dir().join(format!(
        "cgs_cross_path_parity_{}",
        std::process::id()
    ));
    let _ = std::fs::create_dir_all(&tmp_dir);
    let swift_h5 = tmp_dir.join("swift_parity.hdf5");
    let eagle_h5 = tmp_dir.join("eagle_parity.hdf5");

    let writer = r#"
import sys, h5py, numpy as np
swift_path, eagle_path = sys.argv[1], sys.argv[2]
kpc_cm = 3.0856775814913673e21
mpc_cm = 1000.0 * kpc_cm
msun_g = 1.988409870698051e33
u_mass = 1.0e10 * msun_g

# 1. SWIFT with SmoothedElementMassFractions (9 cols: H, He, C, N, O, Ne, Mg, Si, Fe)
with h5py.File(swift_path, "w") as f:
    hdr = f.create_group("Header")
    hdr.attrs["Redshift"] = 1.0
    hdr.attrs["Scale-factor"] = 0.5
    hdr.attrs["BoxSize"] = np.array([1.0, 1.0, 1.0], dtype=np.float64)
    hdr.attrs["NumPart_ThisFile"] = np.array([4, 0, 0, 0, 0, 0], dtype=np.int64)
    hdr.attrs["NumPart_Total"] = np.array([4, 0, 0, 0, 0, 0], dtype=np.int64)
    hdr.attrs["NumFilesPerSnapshot"] = 1
    hdr.attrs["Cosmological run"] = 1
    code = f.create_group("Code")
    code.attrs["Code"] = "SWIFT"
    units = f.create_group("Units")
    units.attrs["Unit length in cgs (U_L)"] = mpc_cm
    units.attrs["Unit mass in cgs (U_M)"] = u_mass
    units.attrs["Unit time in cgs (U_t)"] = mpc_cm / 1.0e5
    cosmo = f.create_group("Cosmology")
    cosmo.attrs["h"] = 0.6777
    cosmo.attrs["Omega_m"] = 0.307
    cosmo.attrs["Omega_lambda"] = 0.693
    cosmo.attrs["Redshift"] = 1.0
    cosmo.attrs["Scale-factor"] = 0.5
    hs = f.create_group("HydroScheme")
    hs.attrs["Kernel function"] = "Cubic spline (M4)"
    p0 = f.create_group("PartType0")
    p0.create_dataset("Coordinates", data=np.array([[0.10, 0.10, 0.10], [0.12, 0.10, 0.10], [0.10, 0.12, 0.10], [0.10, 0.10, 0.12]], dtype=np.float64))
    p0.create_dataset("Velocities", data=np.zeros((4, 3), dtype=np.float64))
    p0.create_dataset("Densities", data=np.array([2.0e3, 3.0e3, 4.0e3, 5.0e3], dtype=np.float64))
    p0.create_dataset("InternalEnergies", data=np.array([100.0, 200.0, 300.0, 400.0], dtype=np.float64))
    p0.create_dataset("Masses", data=np.array([1.0e-5, 2.0e-5, 3.0e-5, 4.0e-5], dtype=np.float64))
    p0.create_dataset("SmoothingLengths", data=np.array([0.004, 0.004, 0.004, 0.004], dtype=np.float64))
    p0.create_dataset("SmoothedMetalMassFractions", data=np.full(4, 0.0127, dtype=np.float64))
    p0.create_dataset("StarFormationRates", data=np.array([0.25, -0.5, 0.0, 1.0], dtype=np.float64))
    elems = np.tile(np.array([0.75, 0.24, 0.002, 0.0006, 0.005, 0.0012, 0.0006, 0.00065, 0.0012], dtype=np.float64), (4, 1))
    p0.create_dataset("SmoothedElementMassFractions", data=elems)

# 2. Classic EAGLE with Units + Cosmology groups
with h5py.File(eagle_path, "w") as f:
    hdr = f.create_group("Header")
    hdr.attrs["Redshift"] = 1.0
    hdr.attrs["ExpansionFactor"] = 0.5
    hdr.attrs["HubbleParam"] = 0.7
    hdr.attrs["Omega0"] = 0.307
    hdr.attrs["OmegaLambda"] = 0.693
    hdr.attrs["ComovingIntegrationOn"] = 1
    hdr.attrs["BoxSize"] = 1000.0
    hdr.attrs["NumPart_ThisFile"] = np.array([4, 0, 0, 0, 0, 0], dtype=np.int64)
    hdr.attrs["NumPart_Total"] = np.array([4, 0, 0, 0, 0, 0], dtype=np.int64)
    hdr.attrs["NumFilesPerSnapshot"] = 1
    units = f.create_group("Units")
    units.attrs["UnitLength_in_cm"] = kpc_cm
    units.attrs["UnitMass_in_g"] = u_mass
    units.attrs["UnitVelocity_in_cm_per_s"] = 1.0e5
    cosmo = f.create_group("Cosmology")
    cosmo.attrs["h"] = 0.7
    cosmo.attrs["Omega_m"] = 0.307
    cosmo.attrs["Omega_lambda"] = 0.693
    p0 = f.create_group("PartType0")
    p0.create_dataset("Coordinates", data=np.array([[100.0, 100.0, 100.0], [110.0, 100.0, 100.0], [100.0, 110.0, 100.0], [100.0, 100.0, 110.0]], dtype=np.float64))
    p0.create_dataset("Velocities", data=np.zeros((4, 3), dtype=np.float64))
    p0.create_dataset("Density", data=np.array([1.0e-6, 2.0e-6, 3.0e-6, 4.0e-6], dtype=np.float64))
    p0.create_dataset("Temperature", data=np.array([1.0e4, 2.0e4, 5.0e4, 1.0e5], dtype=np.float64))
    p0.create_dataset("Mass", data=np.array([1.0e-5, 2.0e-5, 3.0e-5, 4.0e-5], dtype=np.float64))
    p0.create_dataset("SmoothingLength", data=np.array([5.0, 5.0, 5.0, 5.0], dtype=np.float64))
    p0.create_dataset("SmoothedMetallicity", data=np.full(4, 0.0127, dtype=np.float64))
    ea = p0.create_group("SmoothedElementAbundance")
    ea.create_dataset("Carbon", data=np.full(4, 0.002, dtype=np.float64))
"#;

    if run_python_script(
        writer,
        &[swift_h5.to_str().unwrap(), eagle_h5.to_str().unwrap()],
    )
    .is_none()
    {
        let _ = std::fs::remove_dir_all(&tmp_dir);
        return;
    }

    // Load both via Python bridge -> CGS1 -> Rust GasSnapshot
    let (py_swift, _) =
        load_hdf5_subvolume(&swift_h5, &SubvolumeFilter::default()).expect("load SWIFT via bridge");
    let (py_eagle, _) =
        load_hdf5_subvolume(&eagle_h5, &SubvolumeFilter::default()).expect("load EAGLE via bridge");

    // Verify SWIFT element_abundances are populated by the Python bridge
    let swift_el = py_swift
        .element_abundances
        .as_ref()
        .expect("SWIFT SmoothedElementMassFractions must populate element_abundances");
    assert!((swift_el.c_frac[0] as f64 - 0.002).abs() < 1e-6);
    assert!((swift_el.o_frac[0] as f64 - 0.005).abs() < 1e-6);
    assert!((swift_el.fe_frac[0] as f64 - 0.0012).abs() < 1e-6);
    assert!((swift_el.h_mass_fraction(0) - 0.75).abs() < 1e-6);

    // Build identical SWIFT JSON for pure-Rust universal_import and assert parity with Python bridge
    let swift_json = serde_json::json!({
        "sim_code": "SWIFT",
        "Header": {
            "Redshift": 1.0,
            "Scale-factor": 0.5,
            "BoxSize": [1.0, 1.0, 1.0],
            "Cosmological run": 1
        },
        "Units": {
            "Unit length in cgs (U_L)": 3.085_677_581_491_367e24,
            "Unit mass in cgs (U_M)": 1.988_409_870_698_051e43,
            "Unit time in cgs (U_t)": 3.085_677_581_491_367e19
        },
        "Cosmology": {
            "h": 0.6777,
            "Omega_m": 0.307,
            "Omega_lambda": 0.693,
            "Redshift": 1.0,
            "Scale-factor": 0.5
        },
        "HydroScheme": {
            "Kernel function": "Cubic spline (M4)"
        },
        "PartType0": {
            "Coordinates": [[0.10, 0.10, 0.10], [0.12, 0.10, 0.10], [0.10, 0.12, 0.10], [0.10, 0.10, 0.12]],
            "Velocities": [[0.0, 0.0, 0.0], [0.0, 0.0, 0.0], [0.0, 0.0, 0.0], [0.0, 0.0, 0.0]],
            "Densities": [2.0e3, 3.0e3, 4.0e3, 5.0e3],
            "InternalEnergies": [100.0, 200.0, 300.0, 400.0],
            "Masses": [1.0e-5, 2.0e-5, 3.0e-5, 4.0e-5],
            "SmoothingLengths": [0.004, 0.004, 0.004, 0.004],
            "SmoothedMetalMassFractions": [0.0127, 0.0127, 0.0127, 0.0127],
            "StarFormationRates": [0.25, -0.5, 0.0, 1.0]
        }
    });
    let raw_swift = parse_gadget_swift_json(&swift_json.to_string(), "swift_parity.json")
        .expect("parse SWIFT JSON");
    let swift_map = SchemaMapping {
        x: Some("PartType0/Coordinates[x]".into()),
        y: Some("PartType0/Coordinates[y]".into()),
        z: Some("PartType0/Coordinates[z]".into()),
        vx: Some("PartType0/Velocities[x]".into()),
        vy: Some("PartType0/Velocities[y]".into()),
        vz: Some("PartType0/Velocities[z]".into()),
        density: Some("PartType0/Densities".into()),
        temperature: Some("PartType0/InternalEnergies".into()),
        mass: Some("PartType0/Masses".into()),
        metallicity: Some("PartType0/SmoothedMetalMassFractions".into()),
        hsml: Some("PartType0/SmoothingLengths".into()),
        star_formation_rate: Some("PartType0/StarFormationRates".into()),
        ..Default::default()
    };
    let mut swift_units: UnitConversionSpec = raw_swift.inferred_units.clone();
    swift_units.hydrogen_mass_fraction = 0.75; // matches SmoothedElementMassFractions[:, 0]
    swift_units.mu = swift_units.mu_from_electron_abundance(1.16);
    let (rust_swift, _) =
        convert_to_gas_snapshot(&raw_swift, &swift_map, &swift_units, Some("swift_parity"))
            .expect("convert SWIFT");

    assert_eq!(py_swift.meta.format, cgs_core::SimFormat::Swift);
    assert_eq!(rust_swift.meta.format, cgs_core::SimFormat::Swift);
    assert!((raw_swift.box_size_kpc_hint.unwrap() - 500.0).abs() < 1e-6);
    assert!((rust_swift.meta.box_size_kpc - 500.0).abs() < 1e-4);
    assert_eq!(rust_swift.len(), py_swift.len());
    for i in 0..py_swift.len() {
        let rel_m = ((rust_swift.mass_msun[i] - py_swift.mass_msun[i]) / py_swift.mass_msun[i]).abs();
        assert!(rel_m < 1e-5, "SWIFT mass mismatch at {i}: rust={} py={}", rust_swift.mass_msun[i], py_swift.mass_msun[i]);
        let rel_h = ((rust_swift.hsml_kpc[i] - py_swift.hsml_kpc[i]) / py_swift.hsml_kpc[i]).abs();
        assert!(rel_h < 1e-5, "SWIFT hsml support mismatch at {i}: rust={} py={}", rust_swift.hsml_kpc[i], py_swift.hsml_kpc[i]);
        let rel_nh = ((rust_swift.nh_cm3[i] - py_swift.nh_cm3[i]) / py_swift.nh_cm3[i]).abs();
        assert!(rel_nh < 1e-5, "SWIFT n_H mismatch at {i}: rust={} py={}", rust_swift.nh_cm3[i], py_swift.nh_cm3[i]);
        let rel_t = ((rust_swift.temp_k[i] - py_swift.temp_k[i]) / py_swift.temp_k[i]).abs();
        assert!(rel_t < 1e-5, "SWIFT temp mismatch at {i}: rust={} py={}", rust_swift.temp_k[i], py_swift.temp_k[i]);
        let rel_z = ((rust_swift.metallicity_zsun[i] - py_swift.metallicity_zsun[i]) / py_swift.metallicity_zsun[i]).abs();
        assert!(rel_z < 1e-5, "SWIFT metallicity mismatch at {i}: rust={} py={}", rust_swift.metallicity_zsun[i], py_swift.metallicity_zsun[i]);
        if py_swift.sfr_msun_yr[i] == 0.0 {
            assert_eq!(rust_swift.sfr_msun_yr[i], 0.0, "SWIFT zero/negative SFR mismatch at {i}");
        } else {
            let rel_sfr = ((rust_swift.sfr_msun_yr[i] - py_swift.sfr_msun_yr[i]) / py_swift.sfr_msun_yr[i]).abs();
            assert!(rel_sfr < 1e-4, "SWIFT SFR mismatch at {i}: rust={} py={}", rust_swift.sfr_msun_yr[i], py_swift.sfr_msun_yr[i]);
        }
        assert_eq!(rust_swift.x_hi[i], py_swift.x_hi[i], "SWIFT missing x_hi parity");
    }

    // Also verify EAGLE mass/hsml/nh/x_hi parity between Rust and Python bridge
    let eagle_json = serde_json::json!({
        "sim_code": "EAGLE",
        "Header": {
            "Redshift": 1.0,
            "HubbleParam": 0.7,
            "Omega0": 0.307,
            "OmegaLambda": 0.693,
            "ComovingIntegrationOn": 1,
            "BoxSize": 1000.0
        },
        "Units": {
            "UnitLength_in_cm": 3.085_677_581_491_367e21,
            "UnitMass_in_g": 1.988_409_870_698_051e43,
            "UnitVelocity_in_cm_per_s": 1.0e5
        },
        "Cosmology": {
            "h": 0.7,
            "Omega_m": 0.307,
            "Omega_lambda": 0.693
        },
        "PartType0": {
            "Coordinates": [[100.0, 100.0, 100.0], [110.0, 100.0, 100.0], [100.0, 110.0, 100.0], [100.0, 100.0, 110.0]],
            "Velocities": [[0.0, 0.0, 0.0], [0.0, 0.0, 0.0], [0.0, 0.0, 0.0], [0.0, 0.0, 0.0]],
            "Density": [1.0e-6, 2.0e-6, 3.0e-6, 4.0e-6],
            "Temperature": [1.0e4, 2.0e4, 5.0e4, 1.0e5],
            "Mass": [1.0e-5, 2.0e-5, 3.0e-5, 4.0e-5],
            "SmoothingLength": [5.0, 5.0, 5.0, 5.0],
            "SmoothedMetallicity": [0.0127, 0.0127, 0.0127, 0.0127]
        }
    });
    let raw_eagle = parse_gadget_swift_json(&eagle_json.to_string(), "eagle_parity.json")
        .expect("parse EAGLE JSON");
    let eagle_map = SchemaMapping {
        x: Some("PartType0/Coordinates[x]".into()),
        y: Some("PartType0/Coordinates[y]".into()),
        z: Some("PartType0/Coordinates[z]".into()),
        vx: Some("PartType0/Velocities[x]".into()),
        vy: Some("PartType0/Velocities[y]".into()),
        vz: Some("PartType0/Velocities[z]".into()),
        density: Some("PartType0/Density".into()),
        temperature: Some("PartType0/Temperature".into()),
        mass: Some("PartType0/Mass".into()),
        metallicity: Some("PartType0/SmoothedMetallicity".into()),
        hsml: Some("PartType0/SmoothingLength".into()),
        ..Default::default()
    };
    let (rust_eagle, _) = convert_to_gas_snapshot(
        &raw_eagle,
        &eagle_map,
        &raw_eagle.inferred_units,
        Some("eagle_parity"),
    )
    .expect("convert EAGLE");

    assert_eq!(rust_eagle.len(), py_eagle.len());
    assert!(
        py_eagle.meta.cosmology.is_some(),
        "Python write_cgs1 must preserve CGS1_FLAG_COSMOLOGY into Rust GasSnapshot::read_cgs1"
    );
    assert_eq!(
        py_eagle.meta.cosmology, rust_eagle.meta.cosmology,
        "Python CGS1 cosmology trailer must match Rust universal_import cosmology"
    );
    for i in 0..py_eagle.len() {
        let rel_m = ((rust_eagle.mass_msun[i] - py_eagle.mass_msun[i]) / py_eagle.mass_msun[i]).abs();
        assert!(rel_m < 1e-5, "EAGLE mass mismatch at {i}: rust={} py={}", rust_eagle.mass_msun[i], py_eagle.mass_msun[i]);
        let rel_h = ((rust_eagle.hsml_kpc[i] - py_eagle.hsml_kpc[i]) / py_eagle.hsml_kpc[i]).abs();
        assert!(rel_h < 1e-5, "EAGLE hsml mismatch at {i}: rust={} py={}", rust_eagle.hsml_kpc[i], py_eagle.hsml_kpc[i]);
        let rel_nh = ((rust_eagle.nh_cm3[i] - py_eagle.nh_cm3[i]) / py_eagle.nh_cm3[i]).abs();
        assert!(rel_nh < 1e-5, "EAGLE n_H mismatch at {i}: rust={} py={}", rust_eagle.nh_cm3[i], py_eagle.nh_cm3[i]);
        let rel_t = ((rust_eagle.temp_k[i] - py_eagle.temp_k[i]) / py_eagle.temp_k[i]).abs();
        assert!(rel_t < 1e-5, "EAGLE temp mismatch at {i}: rust={} py={}", rust_eagle.temp_k[i], py_eagle.temp_k[i]);
        assert_eq!(rust_eagle.x_hi[i], py_eagle.x_hi[i], "EAGLE missing x_hi parity");
    }

    let _ = std::fs::remove_dir_all(&tmp_dir);
}

#[test]
fn test_rust_vs_python_ramses_ingest_parity() {
    use cgs_core::universal_import::{
        inspect_parsed_dataset, parse_ramses_dataset, DEFAULT_GAMMA, DEFAULT_MU_IONIZED,
        DEFAULT_SOLAR_Z, DEFAULT_XH, KPC_CM, K_BOLTZMANN_CGS, M_PROTON_G,
    };

    let tmp_dir = std::env::temp_dir().join(format!(
        "cgs_cross_path_ramses_parity_{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&tmp_dir);
    let _ = std::fs::create_dir_all(&tmp_dir);
    let ramses_h5 = tmp_dir.join("ramses_parity.hdf5");

    let unit_l = 50.0 * KPC_CM;
    let unit_d = 2.0e-24;
    let unit_v = 2.0e7; // 200 km/s
    let unit_t = unit_l / unit_v;
    let aexp = 0.5_f64;
    let dx_code = 0.05_f64;

    let writer = r#"
import sys, h5py, numpy as np
out_path, unit_l, unit_d, unit_t, aexp, dx = (
    sys.argv[1], float(sys.argv[2]), float(sys.argv[3]), float(sys.argv[4]), float(sys.argv[5]), float(sys.argv[6])
)
coords = np.array([[0.0, 0.0, 0.0], [0.5, 0.0, 0.0], [0.0, 0.5, 0.0], [0.5, 0.5, 0.5]], dtype=np.float64)
vels = np.zeros((4, 3), dtype=np.float64)
rho = np.array([1.0, 2.0, 3.0, 4.0], dtype=np.float64)
# Specific internal energy u = (P / rho) / (gamma - 1) where P_code = rho_code * [0.5, 1.0, 1.5, 2.0]
p_code = rho * np.array([0.5, 1.0, 1.5, 2.0], dtype=np.float64)
u_code = (p_code / rho) / (5.0 / 3.0 - 1.0)
masses = rho * (dx ** 3)
met = np.full(4, 0.5 * 0.0127, dtype=np.float64)

with h5py.File(out_path, "w") as f:
    hydro = f.create_group("hydro")
    hydro.attrs["ncpu"] = 1
    hydro.attrs["ndim"] = 3
    hydro.attrs["levelmin"] = 6
    hydro.attrs["levelmax"] = 10
    hydro.attrs["boxlen"] = 1.0
    hydro.attrs["aexp"] = aexp
    hydro.attrs["H0"] = 67.74
    hydro.attrs["omega_m"] = 0.3089
    hydro.attrs["omega_l"] = 0.6911
    hydro.attrs["unit_l"] = unit_l
    hydro.attrs["unit_d"] = unit_d
    hydro.attrs["unit_t"] = unit_t
    p0 = f.create_group("PartType0")
    p0.create_dataset("Coordinates", data=coords)
    p0.create_dataset("Velocities", data=vels)
    p0.create_dataset("Density", data=rho)
    p0.create_dataset("InternalEnergy", data=u_code)
    p0.create_dataset("Masses", data=masses)
    p0.create_dataset("Metallicity", data=met)
"#;

    if run_python_script(
        writer,
        &[
            ramses_h5.to_str().unwrap(),
            &format!("{unit_l:.16e}"),
            &format!("{unit_d:.16e}"),
            &format!("{unit_t:.16e}"),
            &format!("{aexp:.16e}"),
            &format!("{dx_code:.16e}"),
        ],
    )
    .is_none()
    {
        let _ = std::fs::remove_dir_all(&tmp_dir);
        return;
    }

    let (py_ramses, _) =
        load_hdf5_subvolume(&ramses_h5, &SubvolumeFilter::default()).expect("load RAMSES via bridge");
    let _ = std::fs::remove_dir_all(&tmp_dir);

    let mut text = format!(
        "ncpu = 1\nndim = 3\nlevelmin = 6\nlevelmax = 10\n\
         boxlen = 1.0\naexp = {aexp:.12e}\nH0 = 67.74\n\
         omega_m = 0.3089\nomega_l = 0.6911\n\
         unit_l = {unit_l:.12e}\nunit_d = {unit_d:.12e}\nunit_t = {unit_t:.12e}\n\
         # HYDRO_TABLE\nx,y,z,vx,vy,vz,rho,P,Z,dx\n"
    );
    let coords = [[0.0, 0.0, 0.0], [0.5, 0.0, 0.0], [0.0, 0.5, 0.0], [0.5, 0.5, 0.5]];
    let rhos = [1.0, 2.0, 3.0, 4.0];
    let ps = [0.5, 2.0, 4.5, 8.0];
    for i in 0..4 {
        text.push_str(&format!(
            "{},{},{},0,0,0,{},{},{},{}\n",
            coords[i][0],
            coords[i][1],
            coords[i][2],
            rhos[i],
            ps[i],
            0.5 * DEFAULT_SOLAR_Z,
            dx_code
        ));
    }
    let raw_rust = parse_ramses_dataset(&text, "ramses_parity").expect("parse RAMSES text");
    let rep_rust = inspect_parsed_dataset(&raw_rust, None, None).unwrap();
    let (rust_ramses, _) = convert_to_gas_snapshot(
        &raw_rust,
        &rep_rust.suggested_mapping,
        &rep_rust.suggested_units,
        Some("ramses_parity"),
    )
    .expect("convert RAMSES");

    assert_eq!(rust_ramses.len(), py_ramses.len());
    assert!((rust_ramses.meta.box_size_kpc - py_ramses.meta.box_size_kpc).abs() < 1e-3);
    assert!((rust_ramses.meta.redshift - py_ramses.meta.redshift).abs() < 1e-6);
    assert_eq!(rust_ramses.meta.cosmology, py_ramses.meta.cosmology);
    let _ = (DEFAULT_GAMMA, DEFAULT_MU_IONIZED, DEFAULT_XH, K_BOLTZMANN_CGS, M_PROTON_G);

    for i in 0..py_ramses.len() {
        let rel_m = ((rust_ramses.mass_msun[i] - py_ramses.mass_msun[i]) / py_ramses.mass_msun[i]).abs();
        assert!(rel_m < 1e-4, "RAMSES mass mismatch at {i}: rust={} py={}", rust_ramses.mass_msun[i], py_ramses.mass_msun[i]);
        let rel_h = ((rust_ramses.hsml_kpc[i] - py_ramses.hsml_kpc[i]) / py_ramses.hsml_kpc[i]).abs();
        assert!(rel_h < 1e-4, "RAMSES hsml mismatch at {i}: rust={} py={}", rust_ramses.hsml_kpc[i], py_ramses.hsml_kpc[i]);
        let rel_nh = ((rust_ramses.nh_cm3[i] - py_ramses.nh_cm3[i]) / py_ramses.nh_cm3[i]).abs();
        assert!(rel_nh < 1e-4, "RAMSES n_H mismatch at {i}: rust={} py={}", rust_ramses.nh_cm3[i], py_ramses.nh_cm3[i]);
        let rel_t = ((rust_ramses.temp_k[i] - py_ramses.temp_k[i]) / py_ramses.temp_k[i]).abs();
        assert!(rel_t < 2e-3, "RAMSES temp mismatch at {i}: rust={} py={}", rust_ramses.temp_k[i], py_ramses.temp_k[i]);
        let rel_z = ((rust_ramses.metallicity_zsun[i] - py_ramses.metallicity_zsun[i]) / py_ramses.metallicity_zsun[i]).abs();
        assert!(rel_z < 1e-4, "RAMSES Z mismatch at {i}: rust={} py={}", rust_ramses.metallicity_zsun[i], py_ramses.metallicity_zsun[i]);
    }
}

#[test]
fn test_rust_vs_python_gadget4_u_to_t_and_bfield_parity() {
    let tmp_dir = std::env::temp_dir().join(format!(
        "cgs_gadget4_parity_{}",
        std::process::id()
    ));
    let _ = std::fs::create_dir_all(&tmp_dir);
    let g4_h5 = tmp_dir.join("gadget4_parity.hdf5");
    let script = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../scripts/tests/hdf5_fixture.py");

    if run_python_script(
        &format!(
            "import sys; sys.path.insert(0, r'{}'); import hdf5_fixture as fx; fx.write_fixture(sys.argv[1], 'gadget4')",
            script.parent().unwrap().display()
        ),
        &[g4_h5.to_str().unwrap()],
    )
    .is_none()
    {
        let _ = std::fs::remove_dir_all(&tmp_dir);
        return;
    }
    let (py_g4, _) =
        load_hdf5_subvolume(&g4_h5, &SubvolumeFilter::default()).expect("load Gadget-4 via bridge");
    assert_eq!(py_g4.meta.format, cgs_core::SimFormat::Gadget4);

    // Build identical Gadget-4 JSON payload matching scripts/tests/hdf5_fixture.py ("gadget4")
    let n = 64usize;
    let a = 0.5_f64;
    let h = 0.7_f64;
    let u_l = 3.085_677_581_491_367e21_f64;
    let u_m = 2.0 * 1.988_409_870_698_051e43_f64;
    let u_v = 2.0e5_f64;
    let mut coords = Vec::with_capacity(n);
    let mut vels = Vec::with_capacity(n);
    let mut dens = Vec::with_capacity(n);
    let mut u_int = Vec::with_capacity(n);
    let mut xe = Vec::with_capacity(n);
    let mut metals = Vec::with_capacity(n);
    let mut masses = Vec::with_capacity(n);
    let mut hsml = Vec::with_capacity(n);
    let mut bfield = Vec::with_capacity(n);
    for i in 0..n {
        let fi = i as f64;
        coords.push([
            500.0 + 10.0 * ((i % 4) as f64),
            500.0 + 10.0 * (((i / 4) % 4) as f64),
            500.0 + 10.0 * ((i / 16) as f64),
        ]);
        vels.push([0.0, 0.0, 0.0]);
        dens.push(5.0e-7 * (1.0 + fi));
        u_int.push(100.0 * (1.0 + fi));
        xe.push(1.0 + 0.01 * fi);
        metals.push(0.0127 * (1.0 + fi) / (n as f64));
        masses.push(1.0e-5);
        hsml.push(5.0);
        bfield.push([3.0e-6, 4.0e-6, 0.0]);
    }
    let g4_json = serde_json::json!({
        "sim_code": "Gadget-4",
        "Header": {
            "Redshift": 1.0,
            "Time": a,
            "BoxSize": 1000.0,
            "HubbleParam": h,
            "Omega0": 0.3089,
            "OmegaLambda": 0.6911,
            "Flag_Sfr": 1,
            "Git_commit": "deadbeef-gadget4"
        },
        "Parameters": {
            "ComovingIntegrationOn": 1,
            "UnitLength_in_cm": u_l,
            "UnitMass_in_g": u_m,
            "UnitVelocity_in_cm_per_s": u_v
        },
        "PartType0": {
            "Coordinates": coords,
            "Velocities": vels,
            "Density": dens,
            "InternalEnergy": u_int,
            "ElectronAbundance": xe,
            "Metallicity": metals,
            "Masses": masses,
            "SmoothingLength": hsml,
            "MagneticField": bfield
        }
    });
    let raw_g4 = parse_gadget_swift_json(&g4_json.to_string(), "gadget4_parity.json")
        .expect("parse Gadget-4 JSON");
    let g4_map = SchemaMapping {
        x: Some("PartType0/Coordinates[x]".into()),
        y: Some("PartType0/Coordinates[y]".into()),
        z: Some("PartType0/Coordinates[z]".into()),
        vx: Some("PartType0/Velocities[x]".into()),
        vy: Some("PartType0/Velocities[y]".into()),
        vz: Some("PartType0/Velocities[z]".into()),
        density: Some("PartType0/Density".into()),
        temperature: Some("PartType0/InternalEnergy".into()),
        electron_abundance: Some("PartType0/ElectronAbundance".into()),
        mass: Some("PartType0/Masses".into()),
        metallicity: Some("PartType0/Metallicity".into()),
        hsml: Some("PartType0/SmoothingLength".into()),
        bx: Some("PartType0/MagneticField[x]".into()),
        by: Some("PartType0/MagneticField[y]".into()),
        bz: Some("PartType0/MagneticField[z]".into()),
        ..Default::default()
    };
    let (rust_g4, _) =
        convert_to_gas_snapshot(&raw_g4, &g4_map, &raw_g4.inferred_units, Some("gadget4_parity"))
            .expect("convert Gadget-4");

    assert_eq!(rust_g4.len(), py_g4.len());
    for i in 0..py_g4.len() {
        let rel_t = ((rust_g4.temp_k[i] - py_g4.temp_k[i]) / py_g4.temp_k[i]).abs();
        assert!(rel_t < 1e-5, "Gadget-4 u->T mismatch at {i}: rust={} py={}", rust_g4.temp_k[i], py_g4.temp_k[i]);
        let rel_nh = ((rust_g4.nh_cm3[i] - py_g4.nh_cm3[i]) / py_g4.nh_cm3[i]).abs();
        assert!(rel_nh < 1e-5, "Gadget-4 n_H mismatch at {i}: rust={} py={}", rust_g4.nh_cm3[i], py_g4.nh_cm3[i]);
        let rel_m = ((rust_g4.mass_msun[i] - py_g4.mass_msun[i]) / py_g4.mass_msun[i]).abs();
        assert!(rel_m < 1e-5, "Gadget-4 mass mismatch at {i}: rust={} py={}", rust_g4.mass_msun[i], py_g4.mass_msun[i]);
        let rel_h = ((rust_g4.hsml_kpc[i] - py_g4.hsml_kpc[i]) / py_g4.hsml_kpc[i]).abs();
        assert!(rel_h < 1e-5, "Gadget-4 hsml mismatch at {i}: rust={} py={}", rust_g4.hsml_kpc[i], py_g4.hsml_kpc[i]);
        assert!((rust_g4.vx_kms[i] - py_g4.vx_kms[i]).abs() < 1e-5, "Gadget-4 vx mismatch at {i}");
        let rel_bx = ((rust_g4.bx_ug[i] - py_g4.bx_ug[i]) / py_g4.bx_ug[i]).abs();
        assert!(rel_bx < 1e-5, "Gadget-4 bx_ug mismatch at {i}: rust={} py={}", rust_g4.bx_ug[i], py_g4.bx_ug[i]);
        let rel_by = ((rust_g4.by_ug[i] - py_g4.by_ug[i]) / py_g4.by_ug[i]).abs();
        assert!(rel_by < 1e-5, "Gadget-4 by_ug mismatch at {i}: rust={} py={}", rust_g4.by_ug[i], py_g4.by_ug[i]);
    }

    let _ = std::fs::remove_dir_all(&tmp_dir);
}
