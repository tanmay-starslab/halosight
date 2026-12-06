//! Schema-agnostic simulation code classification and physical field alias resolution.
//!
//! Maps canonical astrophysical quantities (coordinates, mass, density, temperature,
//! internal energy, electron abundance, metallicity, velocity, smoothing length, volume,
//! neutral hydrogen, star formation rate, dust mass, magnetic field) across major
//! cosmological simulation codes and grid/observational formats without hard-coding a
//! single HDF5 schema.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;

/// Gas fields written only by SIMBA/MUFASA-style GIZMO runs (Grackle, dust, decoupled winds,
/// H2-based star formation). Two or more of them identify SIMBA.
const SIMBA_GAS_FIELDS: [&str; 5] = [
    "GrackleHI",
    "Dust_Masses",
    "NWindLaunches",
    "FractionH2",
    "DelayTime",
];

/// Root attributes written by Athena++ HDF5 outputs (`src/outputs/athena_hdf5.cpp`),
/// matching `ATHENA_ROOT_ATTRS` in `scripts/hdf5_mmap_bridge.py`. All five must be present.
const ATHENA_ROOT_ATTRS: [&str; 5] = [
    "RootGridX1",
    "RootGridSize",
    "MeshBlockSize",
    "DatasetNames",
    "VariableNames",
];

/// Canonical simulation family or dataset container kind.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum SimCodeKind {
    ArepoTng,
    GizmoFire,
    GizmoStarforge,
    Simba,
    Gadget4,
    Eagle,
    Swift,
    AthenaGrid,
    EnzoGrid,
    RamsesAmr,
    FitsCube,
    NumpyNpz,
    CgsBinary,
    GenericHdf5,
    /// Opened by `yt.load` in the bridge; the code is only known once yt reads it.
    YtGeneric,
}

impl SimCodeKind {
    /// Human-readable label for UI badges and logs.
    pub fn display_name(self) -> &'static str {
        match self {
            Self::ArepoTng => "AREPO / IllustrisTNG",
            Self::GizmoFire => "GIZMO / FIRE-2",
            Self::GizmoStarforge => "GIZMO / STARFORGE (Sub-pc GMC)",
            Self::Simba => "SIMBA (GIZMO-MFM)",
            Self::Gadget4 => "Gadget-4",
            Self::Eagle => "EAGLE",
            Self::Swift => "SWIFT",
            Self::AthenaGrid => "Athena++ Grid",
            Self::EnzoGrid => "Enzo AMR Grid",
            Self::RamsesAmr => "RAMSES AMR",
            Self::FitsCube => "FITS Data Cube",
            Self::NumpyNpz => "NumPy Archive (NPZ/NPY)",
            Self::CgsBinary => "CGS1 Binary",
            Self::GenericHdf5 => "Generic HDF5",
            Self::YtGeneric => "Read via yt",
        }
    }

    /// Infer simulation code from discovered HDF5 gas dataset names, top-level group names,
    /// and header attribute names.
    pub fn detect_from_hdf5_schema(
        gas_fields: &[&str],
        top_groups: &[&str],
        header_attrs: &[&str],
    ) -> Self {
        Self::detect_from_hdf5_schema_with_provenance(gas_fields, top_groups, header_attrs, &[])
    }

    /// Infer simulation code from HDF5 schema plus optional provenance strings such as
    /// `CutoutInfo.Selection["source"]` and `Header["SimulationName"]`.
    ///
    /// Slimmed FIRE-2 and SIMBA cutouts rename gas fields to the TNG `GFM_*` schema, so their
    /// provenance is the only record of the originating code.
    pub fn detect_from_hdf5_schema_with_provenance(
        gas_fields: &[&str],
        top_groups: &[&str],
        header_attrs: &[&str],
        provenance: &[&str],
    ) -> Self {
        let has_field = |needle: &str| {
            gas_fields.iter().any(|f| {
                let leaf = f.rsplit('/').next().unwrap_or(f);
                leaf.eq_ignore_ascii_case(needle) || f.eq_ignore_ascii_case(needle)
            })
        };
        let has_group = |needle: &str| top_groups.iter().any(|g| g.eq_ignore_ascii_case(needle));
        let has_attr = |needle: &str| header_attrs.iter().any(|a| a.eq_ignore_ascii_case(needle));
        let has_prov_token = |needle: &str| {
            provenance
                .iter()
                .any(|p| p.to_ascii_lowercase().contains(needle))
        };
        let has_prov_word = |word: &str| {
            provenance.iter().any(|p| {
                p.split(|c: char| !c.is_ascii_alphanumeric())
                    .any(|tok| tok.eq_ignore_ascii_case(word))
            })
        };

        // SWIFT: explicit SWIFT provenance, pluralized SWIFT field names, or Units + Cosmology
        // paired with SWIFT `SmoothingLengths` (classic EAGLE also has Units + Cosmology, so those
        // two groups alone must not match SWIFT).
        if has_prov_word("swift")
            || (has_group("Units") && has_group("Cosmology") && has_field("SmoothingLengths"))
            || (has_field("Densities") && has_field("SmoothingLengths"))
            || has_field("InternalEnergies")
            || has_field("MetalMassFractions")
            || has_field("SmoothedMetalMassFractions")
            || has_field("ElementMassFractions")
            || has_field("SmoothedElementMassFractions")
        {
            return Self::Swift;
        }

        // SIMBA / MUFASA: two or more SIMBA-specific gas fields, the same rule as the Python
        // bridge (`SIMBA_GAS_FIELDS`), or run provenance (slimmed SIMBA cutouts use GFM_* names).
        // AGS-Softening alone is generic GIZMO adaptive softening, not SIMBA.
        if SIMBA_GAS_FIELDS.iter().filter(|f| has_field(f)).count() >= 2
            || has_prov_token("simba")
            || has_prov_token("mufasa")
        {
            return Self::Simba;
        }

        // EAGLE: SmoothedMetallicity or ElementAbundance subgroup (or provenance)
        if has_field("SmoothedMetallicity")
            || has_field("ElementAbundance")
            || has_field("SmoothedElementAbundance")
            || gas_fields
                .iter()
                .any(|f| f.contains("ElementAbundance/"))
            || has_prov_token("eagle")
        {
            return Self::Eagle;
        }

        // FIRE-2 provenance (CutoutInfo.Selection["source"] / Header SimulationName / ReadMe),
        // checked before GFM_* because slimmed FIRE-2 cutouts carry TNG field names.
        if has_prov_word("fire") || has_attr("Compactify_Version") {
            return Self::GizmoFire;
        }

        // AREPO / IllustrisTNG: GFM_* fields or TNG/Illustris provenance
        if has_prov_token("tng")
            || has_prov_token("illustris")
            || has_field("GFM_Metallicity")
            || has_field("GFM_Metals")
            || has_field("GFM_CoolingRate")
            || has_field("GFM_AGNRadiation")
        {
            return Self::ArepoTng;
        }

        // GIZMO / STARFORGE (Sub-pc GMC): PartType5 protostar/sink schema or molecular cloud fields
        if has_field("ProtoStellarStage")
            || has_field("ProtoStellarRadius_inSolar")
            || has_field("MolecularMassFraction")
            || (has_group("PartType5")
                && has_field("SmoothingLength")
                && (has_field("BH_Mass")
                    || has_field("StarFormationTime")
                    || has_field("Dust_Temperature")))
        {
            return Self::GizmoStarforge;
        }

        // Explicit Gadget-4 layout: Parameters or Config top-level groups (after FIRE provenance /
        // Compactify_Version, AREPO/TNG GFM_*, and STARFORGE, and before generic SmoothingLength
        // + Metallicity / Git_commit heuristics).
        if has_group("PartType0")
            && (has_group("Parameters") || has_group("Config"))
            && !has_group("hydro")
        {
            return Self::Gadget4;
        }

        // GIZMO / FIRE-2: SmoothingLength + Metallicity (or FIRE-specific header attrs)
        // Checked before generic `Git_commit` fallback since modern GIZMO/Gadget-4 also write Git_commit.
        if has_field("SmoothingLength")
            && (has_field("Metallicity")
                || has_field("Potential")
                || has_attr("Flag_Sfr")
                || has_attr("Flag_Metals"))
        {
            return Self::GizmoFire;
        }

        // AREPO / IllustrisTNG moving-mesh fallback: ElectronAbundance without SPH SmoothingLength,
        // matching `scripts/hdf5_mmap_bridge.py`.
        if has_group("PartType0")
            && has_field("ElectronAbundance")
            && !has_field("SmoothingLength")
        {
            return Self::ArepoTng;
        }

        // Athena++ uniform / MeshBlock grid HDF5: require all five root attributes,
        // matching `ATHENA_ROOT_ATTRS` in `scripts/hdf5_mmap_bridge.py`.
        if ATHENA_ROOT_ATTRS.iter().all(|a| has_attr(a)) {
            return Self::AthenaGrid;
        }

        // RAMSES converted HDF5 dump (`hydro` group), matching `scripts/hdf5_mmap_bridge.py`.
        if has_group("hydro") {
            return Self::RamsesAmr;
        }

        // Enzo AMR grid hierarchy (Grid00000001, Grid00010000, ...)
        if top_groups.iter().any(|g| is_enzo_grid_group(g)) {
            return Self::EnzoGrid;
        }

        // Gadget-4 / generic Gadget particle layout (including Parameters/Config/Git_commit/HubbleParam)
        if has_group("PartType0")
            && (has_group("Parameters")
                || has_group("Config")
                || has_attr("Git_commit")
                || has_attr("HubbleParam")
                || (has_field("Coordinates")
                    && (has_field("Density") || has_field("InternalEnergy"))))
        {
            return Self::Gadget4;
        }

        Self::GenericHdf5
    }
}

/// Particle/cell counts grouped by standard cosmological species.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct PartTypeCounts {
    pub gas: u64,
    pub dm: u64,
    pub stars: u64,
    pub bh: u64,
}

impl PartTypeCounts {
    /// Total count across gas, dark matter, stars, and black holes.
    #[inline]
    pub fn total(self) -> u64 {
        self.gas
            .saturating_add(self.dm)
            .saturating_add(self.stars)
            .saturating_add(self.bh)
    }
}

/// Canonical physical quantity key used by `FieldAliasTable`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum CanonicalField {
    Coordinates,
    Mass,
    Density,
    Temperature,
    InternalEnergy,
    ElectronAbundance,
    Metallicity,
    Velocity,
    SmoothingLength,
    Volume,
    NeutralHydrogen,
    StarFormationRate,
    DustMass,
    MagneticField,
}

impl CanonicalField {
    /// All canonical fields in deterministic discovery order.
    pub const ALL: &'static [CanonicalField] = &[
        Self::Coordinates,
        Self::Mass,
        Self::Density,
        Self::Temperature,
        Self::InternalEnergy,
        Self::ElectronAbundance,
        Self::Metallicity,
        Self::Velocity,
        Self::SmoothingLength,
        Self::Volume,
        Self::NeutralHydrogen,
        Self::StarFormationRate,
        Self::DustMass,
        Self::MagneticField,
    ];

    /// Short canonical identifier string.
    pub fn key(self) -> &'static str {
        match self {
            Self::Coordinates => "coordinates",
            Self::Mass => "mass",
            Self::Density => "density",
            Self::Temperature => "temperature",
            Self::InternalEnergy => "internal_energy",
            Self::ElectronAbundance => "electron_abundance",
            Self::Metallicity => "metallicity",
            Self::Velocity => "velocity",
            Self::SmoothingLength => "smoothing_length",
            Self::Volume => "volume",
            Self::NeutralHydrogen => "neutral_hydrogen",
            Self::StarFormationRate => "star_formation_rate",
            Self::DustMass => "dust_mass",
            Self::MagneticField => "magnetic_field",
        }
    }

    /// Default expected vector component count for the canonical quantity.
    pub fn default_components(self) -> usize {
        match self {
            Self::Coordinates | Self::Velocity | Self::MagneticField => 3,
            _ => 1,
        }
    }

    /// Default physical units hint string.
    pub fn default_units_hint(self) -> &'static str {
        match self {
            Self::Coordinates | Self::SmoothingLength => "kpc",
            Self::Mass | Self::DustMass => "Msun",
            Self::Density => "cm^-3",
            Self::Temperature => "K",
            Self::InternalEnergy => "(km/s)^2",
            Self::ElectronAbundance | Self::NeutralHydrogen => "dimensionless",
            Self::Metallicity => "Z_sun",
            Self::Velocity => "km/s",
            Self::Volume => "kpc^3",
            Self::StarFormationRate => "Msun/yr",
            Self::MagneticField => "uG",
        }
    }
}

/// Discovered physical field available inside a simulation or cube dataset.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DiscoveredField {
    pub canonical: String,
    pub source_path: String,
    pub dtype: String,
    pub components: usize,
    pub units_hint: String,
}

/// Complete resolved field mapping for a dataset's gas/grid schema.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ResolvedFieldMap {
    pub coordinates: Option<String>,
    pub mass: Option<String>,
    pub density: Option<String>,
    pub temperature: Option<String>,
    pub internal_energy: Option<String>,
    pub electron_abundance: Option<String>,
    pub metallicity: Option<String>,
    pub velocity: Option<String>,
    pub smoothing_length: Option<String>,
    pub volume: Option<String>,
    pub neutral_hydrogen: Option<String>,
    pub star_formation_rate: Option<String>,
    pub dust_mass: Option<String>,
    pub magnetic_field: Option<String>,
}

impl ResolvedFieldMap {
    /// Returns `true` if minimum fields required for 3D thermodynamic visualization are present
    /// (coordinates, density, and either direct temperature or internal energy).
    pub fn has_minimum_gas_fields(&self) -> bool {
        self.coordinates.is_some()
            && self.density.is_some()
            && (self.temperature.is_some() || self.internal_energy.is_some())
    }
}

/// Schema-agnostic alias table mapping canonical astrophysical quantities across
/// Arepo/TNG, FIRE-2/GIZMO, SIMBA, EAGLE, SWIFT, Gadget-4, and generic HDF5/NPZ layouts.
#[derive(Debug, Clone)]
pub struct FieldAliasTable {
    aliases: HashMap<CanonicalField, Vec<&'static str>>,
}

impl Default for FieldAliasTable {
    fn default() -> Self {
        Self::new()
    }
}

impl FieldAliasTable {
    /// Construct the universal multi-code alias table covering all supported simulation families.
    pub fn new() -> Self {
        let mut aliases: HashMap<CanonicalField, Vec<&'static str>> = HashMap::new();

        aliases.insert(
            CanonicalField::Coordinates,
            vec![
                "PartType0/Coordinates",
                "Coordinates",
                "Gas/Coordinates",
                "pos",
                "positions",
                "position",
                "coords",
                "x_kpc",
            ],
        );

        aliases.insert(
            CanonicalField::Mass,
            vec![
                "PartType0/Masses",
                "Masses",
                "PartType0/Mass",
                "Mass",
                "mass",
                "m_msun",
                "cell_mass",
            ],
        );

        aliases.insert(
            CanonicalField::Density,
            vec![
                "PartType0/Density",
                "PartType0/Densities",
                "Density",
                "Densities",
                "rho",
                "density",
                "nH",
                "nh_cm3",
                "NumberDensity",
                "GasDensity",
            ],
        );

        aliases.insert(
            CanonicalField::Temperature,
            vec![
                "PartType0/Temperature",
                "PartType0/Temperatures",
                "Temperature",
                "Temperatures",
                "temp_k",
                "temp",
                "T_K",
                "T",
            ],
        );

        aliases.insert(
            CanonicalField::InternalEnergy,
            vec![
                "PartType0/InternalEnergy",
                "PartType0/InternalEnergies",
                "InternalEnergy",
                "InternalEnergies",
                "SpecificInternalEnergy",
                "u_int",
                "u",
            ],
        );

        aliases.insert(
            CanonicalField::ElectronAbundance,
            vec![
                "PartType0/ElectronAbundance",
                "ElectronAbundance",
                "ElectronFraction",
                "ne",
                "xe",
            ],
        );

        aliases.insert(
            CanonicalField::Metallicity,
            vec![
                "PartType0/GFM_Metallicity",
                "GFM_Metallicity",
                "PartType0/SmoothedMetallicity",
                "SmoothedMetallicity",
                "PartType0/SmoothedMetalMassFractions",
                "SmoothedMetalMassFractions",
                "PartType0/MetalMassFractions",
                "MetalMassFractions",
                "PartType0/Metallicity",
                "Metallicity",
                "z_solar",
                "metallicity",
                "Z",
            ],
        );

        aliases.insert(
            CanonicalField::Velocity,
            vec![
                "PartType0/Velocities",
                "Velocities",
                "PartType0/Velocity",
                "Velocity",
                "vel",
                "velocities",
                "v_kms",
            ],
        );

        aliases.insert(
            CanonicalField::SmoothingLength,
            vec![
                "PartType0/SmoothingLength",
                "PartType0/SmoothingLengths",
                "SmoothingLength",
                "SmoothingLengths",
                "PartType0/AGS-Softening",
                "AGS-Softening",
                "PartType0/SubfindHsml",
                "SubfindHsml",
                "hsml_kpc",
                "hsml",
            ],
        );

        aliases.insert(
            CanonicalField::Volume,
            vec![
                "PartType0/Volume",
                "PartType0/Volumes",
                "Volume",
                "Volumes",
                "PartType0/CellVolume",
                "CellVolume",
                "volume",
                "vol",
            ],
        );

        aliases.insert(
            CanonicalField::NeutralHydrogen,
            vec![
                "PartType0/NeutralHydrogenAbundance",
                "NeutralHydrogenAbundance",
                "PartType0/GrackleHI",
                "GrackleHI",
                "PartType0/SpeciesFractions",
                "SpeciesFractions",
                "x_hi",
                "xHI",
                "HI",
            ],
        );

        aliases.insert(
            CanonicalField::StarFormationRate,
            vec![
                "PartType0/StarFormationRate",
                "PartType0/StarFormationRates",
                "StarFormationRate",
                "StarFormationRates",
                "SFR",
                "sfr",
            ],
        );

        aliases.insert(
            CanonicalField::DustMass,
            vec!["PartType0/Dust_Masses", "Dust_Masses", "DustMass", "dust"],
        );

        aliases.insert(
            CanonicalField::MagneticField,
            vec![
                "PartType0/MagneticField",
                "MagneticField",
                "Bfield",
                "B_field",
                "B",
            ],
        );

        Self { aliases }
    }

    /// Construct a code-prioritized alias table (puts the code's native field names first
    /// while retaining all fallback aliases).
    pub fn for_code(kind: SimCodeKind) -> Self {
        let mut table = Self::new();
        match kind {
            SimCodeKind::ArepoTng => {
                table.prioritize(
                    CanonicalField::Metallicity,
                    &["PartType0/GFM_Metallicity", "GFM_Metallicity"],
                );
                table.prioritize(
                    CanonicalField::Volume,
                    &["PartType0/Volume", "Volume"],
                );
            }
            SimCodeKind::GizmoFire => {
                table.prioritize(
                    CanonicalField::Metallicity,
                    &["PartType0/Metallicity", "Metallicity"],
                );
                table.prioritize(
                    CanonicalField::SmoothingLength,
                    &["PartType0/SmoothingLength", "SmoothingLength"],
                );
            }
            SimCodeKind::GizmoStarforge => {
                table.prioritize(
                    CanonicalField::Metallicity,
                    &["PartType0/Metallicity", "Metallicity"],
                );
                table.prioritize(
                    CanonicalField::SmoothingLength,
                    &["PartType0/SmoothingLength", "SmoothingLength"],
                );
                table.prioritize(
                    CanonicalField::MagneticField,
                    &["PartType0/MagneticField", "MagneticField"],
                );
                table.prioritize(
                    CanonicalField::NeutralHydrogen,
                    &[
                        "PartType0/MolecularMassFraction",
                        "MolecularMassFraction",
                        "PartType0/NeutralHydrogenAbundance",
                    ],
                );
            }
            SimCodeKind::Simba => {
                table.prioritize(
                    CanonicalField::NeutralHydrogen,
                    &["PartType0/GrackleHI", "GrackleHI"],
                );
                table.prioritize(
                    CanonicalField::SmoothingLength,
                    &[
                        "PartType0/SmoothingLength",
                        "SmoothingLength",
                        "PartType0/AGS-Softening",
                        "AGS-Softening",
                    ],
                );
            }
            SimCodeKind::Eagle => {
                table.prioritize(
                    CanonicalField::Metallicity,
                    &[
                        "PartType0/SmoothedMetallicity",
                        "SmoothedMetallicity",
                        "PartType0/Metallicity",
                    ],
                );
            }
            SimCodeKind::Swift => {
                table.prioritize(
                    CanonicalField::Density,
                    &["PartType0/Densities", "Densities"],
                );
                table.prioritize(
                    CanonicalField::InternalEnergy,
                    &["PartType0/InternalEnergies", "InternalEnergies"],
                );
                table.prioritize(
                    CanonicalField::Metallicity,
                    &[
                        "PartType0/SmoothedMetalMassFractions",
                        "PartType0/MetalMassFractions",
                        "MetalMassFractions",
                    ],
                );
                table.prioritize(
                    CanonicalField::SmoothingLength,
                    &["PartType0/SmoothingLengths", "SmoothingLengths"],
                );
            }
            _ => {}
        }
        table
    }

    fn prioritize(&mut self, field: CanonicalField, preferred: &[&'static str]) {
        if let Some(list) = self.aliases.get_mut(&field) {
            for &name in preferred.iter().rev() {
                list.retain(|&existing| existing != name);
                list.insert(0, name);
            }
        }
    }

    /// Return ordered candidate aliases for a canonical field.
    pub fn aliases_for(&self, field: CanonicalField) -> &[&'static str] {
        self.aliases.get(&field).map(Vec::as_slice).unwrap_or(&[])
    }

    /// Resolve a canonical quantity against a list of dataset field paths/names.
    ///
    /// Matching priority:
    /// 1. Exact path match (case-sensitive)
    /// 2. Exact leaf-name match after final `/` (case-sensitive)
    /// 3. Case-insensitive path or leaf match
    pub fn resolve_field(&self, field: CanonicalField, available: &[&str]) -> Option<String> {
        let candidates = self.aliases_for(field);

        // Pass 1: exact match
        for &cand in candidates {
            if let Some(&hit) = available.iter().find(|&&avail| avail == cand) {
                return Some(hit.to_string());
            }
        }

        // Pass 2: leaf name match (strips group prefix like "PartType0/" or trailing ".npy")
        for &cand in candidates {
            let cand_leaf = strip_path_and_npy(cand);
            if let Some(&hit) = available
                .iter()
                .find(|&&avail| strip_path_and_npy(avail) == cand_leaf)
            {
                return Some(hit.to_string());
            }
        }

        // Pass 3: case-insensitive match on leaf
        for &cand in candidates {
            let cand_leaf = strip_path_and_npy(cand);
            if let Some(&hit) = available
                .iter()
                .find(|&&avail| strip_path_and_npy(avail).eq_ignore_ascii_case(cand_leaf))
            {
                return Some(hit.to_string());
            }
        }

        None
    }

    /// Resolve all canonical gas fields in one pass.
    pub fn resolve_all(&self, available: &[&str]) -> ResolvedFieldMap {
        ResolvedFieldMap {
            coordinates: self.resolve_field(CanonicalField::Coordinates, available),
            mass: self.resolve_field(CanonicalField::Mass, available),
            density: self.resolve_field(CanonicalField::Density, available),
            temperature: self.resolve_field(CanonicalField::Temperature, available),
            internal_energy: self.resolve_field(CanonicalField::InternalEnergy, available),
            electron_abundance: self.resolve_field(CanonicalField::ElectronAbundance, available),
            metallicity: self.resolve_field(CanonicalField::Metallicity, available),
            velocity: self.resolve_field(CanonicalField::Velocity, available),
            smoothing_length: self.resolve_field(CanonicalField::SmoothingLength, available),
            volume: self.resolve_field(CanonicalField::Volume, available),
            neutral_hydrogen: self.resolve_field(CanonicalField::NeutralHydrogen, available),
            star_formation_rate: self.resolve_field(CanonicalField::StarFormationRate, available),
            dust_mass: self.resolve_field(CanonicalField::DustMass, available),
            magnetic_field: self.resolve_field(CanonicalField::MagneticField, available),
        }
    }

    /// Build a list of `DiscoveredField` entries for every canonical field present in `available`.
    pub fn discover_fields(&self, available: &[&str]) -> Vec<DiscoveredField> {
        let mut out = Vec::new();
        for &cf in CanonicalField::ALL {
            if let Some(source_path) = self.resolve_field(cf, available) {
                out.push(DiscoveredField {
                    canonical: cf.key().to_string(),
                    source_path,
                    dtype: "unknown".to_string(),
                    components: cf.default_components(),
                    units_hint: cf.default_units_hint().to_string(),
                });
            }
        }
        out
    }
}

#[inline]
fn is_enzo_grid_group(name: &str) -> bool {
    name.strip_prefix("Grid")
        .is_some_and(|rest| !rest.is_empty() && rest.bytes().all(|b| b.is_ascii_digit()))
}

#[inline]
fn strip_path_and_npy(name: &str) -> &str {
    let leaf = name.rsplit('/').next().unwrap_or(name);
    leaf.strip_suffix(".npy").unwrap_or(leaf)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_sim_code_detection_across_codes() {
        assert_eq!(
            SimCodeKind::detect_from_hdf5_schema(
                &[
                    "Coordinates",
                    "Density",
                    "InternalEnergy",
                    "ElectronAbundance",
                    "GFM_Metallicity"
                ],
                &["Header", "PartType0", "PartType4"],
                &["BoxSize", "Redshift"],
            ),
            SimCodeKind::ArepoTng
        );

        assert_eq!(
            SimCodeKind::detect_from_hdf5_schema(
                &[
                    "Coordinates",
                    "Density",
                    "InternalEnergy",
                    "SmoothingLength",
                    "Metallicity"
                ],
                &["Header", "PartType0", "PartType4"],
                &["BoxSize", "Flag_Sfr"],
            ),
            SimCodeKind::GizmoFire
        );

        assert_eq!(
            SimCodeKind::detect_from_hdf5_schema(
                &[
                    "PartType0/Coordinates",
                    "PartType0/Density",
                    "PartType0/InternalEnergy",
                    "PartType0/SmoothingLength",
                    "PartType0/MagneticField",
                    "PartType0/MolecularMassFraction",
                    "PartType5/ProtoStellarStage",
                    "PartType5/BH_Mass"
                ],
                &["Header", "PartType0", "PartType5"],
                &["UnitLength_in_cm", "UnitMass_in_g"],
            ),
            SimCodeKind::GizmoStarforge
        );

        assert_eq!(
            SimCodeKind::detect_from_hdf5_schema(
                &[
                    "Coordinates",
                    "Density",
                    "InternalEnergy",
                    "GrackleHI",
                    "Dust_Masses",
                    "AGS-Softening"
                ],
                &["Header", "PartType0"],
                &["BoxSize"],
            ),
            SimCodeKind::Simba
        );

        assert_eq!(
            SimCodeKind::detect_from_hdf5_schema(
                &["Coordinates", "Densities", "InternalEnergies", "MetalMassFractions"],
                &["Header", "Units", "Cosmology", "PartType0"],
                &[],
            ),
            SimCodeKind::Swift
        );

        assert_eq!(
            SimCodeKind::detect_from_hdf5_schema(
                &["Coordinates", "Density", "Temperature", "SmoothedMetallicity"],
                &["Header", "PartType0"],
                &[],
            ),
            SimCodeKind::Eagle
        );

        assert_eq!(
            SimCodeKind::detect_from_hdf5_schema(
                &["Coordinates", "Density", "InternalEnergy", "Masses"],
                &["Header", "PartType0"],
                &[],
            ),
            SimCodeKind::Gadget4
        );

        // Large Enzo snapshots with Grid00010000+ must be detected via ^Grid\d+$,
        // while non-numeric Grid* group names must not false-positive.
        assert_eq!(
            SimCodeKind::detect_from_hdf5_schema(&[], &["Grid00000001"], &[]),
            SimCodeKind::EnzoGrid
        );
        assert_eq!(
            SimCodeKind::detect_from_hdf5_schema(&[], &["Grid00010000"], &[]),
            SimCodeKind::EnzoGrid
        );
        assert_eq!(
            SimCodeKind::detect_from_hdf5_schema(&[], &["Grid12345678"], &[]),
            SimCodeKind::EnzoGrid
        );
        assert_eq!(
            SimCodeKind::detect_from_hdf5_schema(&[], &["Grid", "GridData", "Grid0001_meta"], &[]),
            SimCodeKind::GenericHdf5
        );

        // Converted RAMSES HDF5 (`hydro` group)
        assert_eq!(
            SimCodeKind::detect_from_hdf5_schema(
                &["Coordinates", "Density", "InternalEnergy", "Masses", "Metallicity"],
                &["Header", "PartType0", "hydro"],
                &["BoxSize", "Redshift"],
            ),
            SimCodeKind::RamsesAmr
        );

        // Explicit Gadget-4 with Parameters + Config + SmoothingLength + Metallicity + Git_commit + Flag_Sfr
        // must classify as Gadget4 (NOT GizmoFire or ArepoTng).
        assert_eq!(
            SimCodeKind::detect_from_hdf5_schema(
                &[
                    "Coordinates",
                    "Density",
                    "InternalEnergy",
                    "Masses",
                    "SmoothingLength",
                    "Metallicity",
                    "MagneticField",
                    "Potential",
                ],
                &["Config", "Header", "Parameters", "PartType0", "PartType1"],
                &["BoxSize", "Flag_Sfr", "Flag_Metals", "Git_commit", "HubbleParam"],
            ),
            SimCodeKind::Gadget4
        );
    }

    #[test]
    fn test_slim_cutout_provenance_detection() {
        let slim_tng_fields = [
            "Coordinates",
            "Density",
            "ElectronAbundance",
            "GFM_Metallicity",
            "GFM_Metals",
            "InternalEnergy",
            "Masses",
            "NeutralHydrogenAbundance",
            "Velocities",
        ];
        let groups = ["CutoutInfo", "Header", "PartType0"];
        let attrs = ["BoxSize", "Git_commit", "HubbleParam", "Redshift"];

        // Without provenance, TNG field names fall through to ArepoTng.
        assert_eq!(
            SimCodeKind::detect_from_hdf5_schema(&slim_tng_fields, &groups, &attrs),
            SimCodeKind::ArepoTng
        );

        // Slimmed FIRE-2 cutout carrying CutoutInfo.Selection["source"] or Header SimulationName.
        assert_eq!(
            SimCodeKind::detect_from_hdf5_schema_with_provenance(
                &slim_tng_fields,
                &groups,
                &attrs,
                &["FIRE-2 m12i_res7100 snapshot 600"],
            ),
            SimCodeKind::GizmoFire
        );
        assert_eq!(
            SimCodeKind::detect_from_hdf5_schema_with_provenance(
                &slim_tng_fields,
                &groups,
                &attrs,
                &["FIRE-2"],
            ),
            SimCodeKind::GizmoFire
        );

        // Slimmed SIMBA cutout carrying CutoutInfo.Selection["source"].
        assert_eq!(
            SimCodeKind::detect_from_hdf5_schema_with_provenance(
                &slim_tng_fields,
                &groups,
                &attrs,
                &["SIMBA m100n1024 snapshot 151 (z=0)"],
            ),
            SimCodeKind::Simba
        );

        // Whole-word FIRE match must not false-positive on "campfire".
        assert_eq!(
            SimCodeKind::detect_from_hdf5_schema_with_provenance(
                &slim_tng_fields,
                &groups,
                &attrs,
                &["campfire test run"],
            ),
            SimCodeKind::ArepoTng
        );
    }

    #[test]
    fn test_athena_pp_detection_requires_all_root_attrs() {
        let full_attrs = [
            "RootGridX1",
            "RootGridSize",
            "MeshBlockSize",
            "DatasetNames",
            "VariableNames",
        ];
        assert_eq!(
            SimCodeKind::detect_from_hdf5_schema(&["rho", "press"], &[], &full_attrs),
            SimCodeKind::AthenaGrid
        );

        // Missing any one required root attribute must not classify as Athena++.
        for drop_idx in 0..full_attrs.len() {
            let partial: Vec<&str> = full_attrs
                .iter()
                .enumerate()
                .filter_map(|(i, &a)| (i != drop_idx).then_some(a))
                .collect();
            assert_eq!(
                SimCodeKind::detect_from_hdf5_schema(&["rho", "press"], &[], &partial),
                SimCodeKind::GenericHdf5,
                "dropping {} must not classify as Athena++",
                full_attrs[drop_idx]
            );
        }

        // Legacy broad heuristics (MeshBlock/prim groups, bare rho field, bare MeshBlockSize attr)
        // must not false-positive as Athena++.
        assert_eq!(
            SimCodeKind::detect_from_hdf5_schema(&["rho"], &["MeshBlock", "prim"], &[]),
            SimCodeKind::GenericHdf5
        );
        assert_eq!(
            SimCodeKind::detect_from_hdf5_schema(&["rho"], &[], &["MeshBlockSize"]),
            SimCodeKind::GenericHdf5
        );
    }

    /// Same cases as the Python bridge test (scripts/tests/test_hdf5_bridge_simba.py).
    #[test]
    fn test_simba_detection_matches_shared_table() {
        let table: serde_json::Value = serde_json::from_str(include_str!(
            "../../../../scripts/tests/simba_detection_cases.json"
        ))
        .expect("valid shared SIMBA detection table");
        let cases = table["cases"].as_array().expect("cases array");
        assert!(cases.len() >= 6);
        for case in cases {
            let fields: Vec<&str> = case["fields"]
                .as_array()
                .unwrap()
                .iter()
                .map(|v| v.as_str().unwrap())
                .collect();
            let got = SimCodeKind::detect_from_hdf5_schema(&fields, &["Header", "PartType0"], &[]);
            assert_eq!(
                got == SimCodeKind::Simba,
                case["simba"].as_bool().unwrap(),
                "{}: got {got:?}",
                case["name"]
            );
        }
    }

    #[test]
    fn test_field_alias_resolution_across_schemas() {
        // SWIFT pluralized schema
        let swift_fields = [
            "PartType0/Coordinates",
            "PartType0/Masses",
            "PartType0/Densities",
            "PartType0/InternalEnergies",
            "PartType0/MetalMassFractions",
            "PartType0/SmoothingLengths",
            "PartType0/Velocities",
        ];
        let swift_table = FieldAliasTable::for_code(SimCodeKind::Swift);
        let resolved = swift_table.resolve_all(&swift_fields);
        assert!(resolved.has_minimum_gas_fields());
        assert_eq!(resolved.density.as_deref(), Some("PartType0/Densities"));
        assert_eq!(
            resolved.internal_energy.as_deref(),
            Some("PartType0/InternalEnergies")
        );
        assert_eq!(
            resolved.metallicity.as_deref(),
            Some("PartType0/MetalMassFractions")
        );
        assert_eq!(
            resolved.smoothing_length.as_deref(),
            Some("PartType0/SmoothingLengths")
        );

        // NPZ flat layout with .npy extensions
        let npz_fields = ["x_kpc.npy", "nh_cm3.npy", "temp_k.npy", "z_solar.npy", "hsml_kpc.npy"];
        let generic_table = FieldAliasTable::new();
        let npz_resolved = generic_table.resolve_all(&npz_fields);
        assert!(npz_resolved.has_minimum_gas_fields());
        assert_eq!(npz_resolved.coordinates.as_deref(), Some("x_kpc.npy"));
        assert_eq!(npz_resolved.density.as_deref(), Some("nh_cm3.npy"));
        assert_eq!(npz_resolved.temperature.as_deref(), Some("temp_k.npy"));
        assert_eq!(npz_resolved.metallicity.as_deref(), Some("z_solar.npy"));
        assert_eq!(
            npz_resolved.smoothing_length.as_deref(),
            Some("hsml_kpc.npy")
        );
    }

    #[test]
    fn test_part_type_counts_total() {
        let counts = PartTypeCounts {
            gas: 58_588_459,
            dm: 50_000_000,
            stars: 16_869_462,
            bh: 1,
        };
        assert_eq!(counts.total(), 125_457_922);
    }

    #[test]
    fn test_eagle_total_hydrogen_not_aliased_as_neutral_hydrogen() {
        // EAGLE PartType0/ElementAbundance/Hydrogen is total H mass fraction (X_H ~ 0.75),
        // NOT neutral hydrogen fraction x_HI. It must never resolve as NeutralHydrogen.
        let eagle_fields = [
            "PartType0/Coordinates",
            "PartType0/Density",
            "PartType0/Temperature",
            "PartType0/ElementAbundance/Hydrogen",
            "ElementAbundance/Hydrogen",
        ];
        for table in [FieldAliasTable::new(), FieldAliasTable::for_code(SimCodeKind::Eagle)] {
            let resolved = table.resolve_all(&eagle_fields);
            assert_eq!(resolved.neutral_hydrogen, None);
            let aliases = table.aliases_for(CanonicalField::NeutralHydrogen);
            assert!(!aliases.contains(&"PartType0/ElementAbundance/Hydrogen"));
            assert!(!aliases.contains(&"ElementAbundance/Hydrogen"));
        }
    }

    #[test]
    fn test_swift_excludes_dimensional_electron_number_densities_from_abundance() {
        let swift_fields = [
            "PartType0/Coordinates",
            "PartType0/Densities",
            "PartType0/Temperatures",
            "PartType0/SmoothingLengths",
            "PartType0/ElectronNumberDensities",
            "ElectronNumberDensities",
        ];
        for table in [FieldAliasTable::new(), FieldAliasTable::for_code(SimCodeKind::Swift)] {
            let resolved = table.resolve_all(&swift_fields);
            assert_eq!(resolved.electron_abundance, None);
            let aliases = table.aliases_for(CanonicalField::ElectronAbundance);
            assert!(!aliases.contains(&"PartType0/ElectronNumberDensities"));
            assert!(!aliases.contains(&"ElectronNumberDensities"));
        }

        // SWIFT detection without Cosmology group using Densities + SmoothingLengths or Code provenance
        assert_eq!(
            SimCodeKind::detect_from_hdf5_schema(
                &["Coordinates", "Densities", "Temperatures", "SmoothingLengths"],
                &["Header", "PartType0"],
                &[],
            ),
            SimCodeKind::Swift
        );
        assert_eq!(
            SimCodeKind::detect_from_hdf5_schema_with_provenance(
                &["Coordinates", "Densities", "Temperatures"],
                &["Header", "Code", "PartType0"],
                &[],
                &["SWIFT"],
            ),
            SimCodeKind::Swift
        );
    }
}
