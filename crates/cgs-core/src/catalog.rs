//! Universal Astrophysical Catalog Registry, Pure-Rust CSV/TSV Parser & Fast Hash-Join Engine.
//!
//! Supports IllustrisTNG supplementary data catalogs (`stellar_circs`, `hih2_galaxy`,
//! `stellar_assembly`, `sfr_catalog`, `morphs_kinematic`, `morphs_deeplearn`,
//! `sdss_photometry`, `skirt_morphs`, `disperse`, `halo_structure`, `aperture_masses`,
//! `tng_cluster_coolcore`, `tng_cluster_relaxedness`, `blackhole_summary`, `fof_subhalo_tab_*`),
//! CAESAR/SIMBA, FIRE-2, EAGLE Subfind, and generic tabular catalogs with zero C/HDF5
//! compile-time dependencies.

use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::hash::{BuildHasherDefault, Hasher};
use std::path::Path;
use std::time::Instant;

/// Ultra-fast deterministic integer hasher for `SubfindID`/`GroupID` hash joins (avoids SipHash
/// overhead in debug & release builds; zero external dependencies).
#[derive(Default)]
struct FastI64Hasher(u64);

impl Hasher for FastI64Hasher {
    #[inline]
    fn finish(&self) -> u64 {
        self.0
    }
    #[inline]
    fn write(&mut self, bytes: &[u8]) {
        for &b in bytes {
            self.0 = self.0.wrapping_mul(0x517c_c1b7_2722_0a95) ^ (b as u64);
        }
    }
    #[inline]
    fn write_i64(&mut self, i: i64) {
        let mut x = i as u64;
        x = (x ^ (x >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        self.0 = x ^ (x >> 27);
    }
    #[inline]
    fn write_u64(&mut self, i: u64) {
        let mut x = i;
        x = (x ^ (x >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        self.0 = x ^ (x >> 27);
    }
}

type FastIdMap = HashMap<i64, usize, BuildHasherDefault<FastI64Hasher>>;
type FastIdSet = HashSet<i64, BuildHasherDefault<FastI64Hasher>>;

/// Canonical catalog family detected from filenames and dataset/column schemas.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
pub enum CatalogFamily {
    TngGroupCatalog,
    TngStellarCircs,
    TngHiH2,
    TngStellarAssembly,
    TngSfrCatalog,
    TngMorphsKinematic,
    TngMorphsDeepLearn,
    TngSdssPhotometry,
    TngSkirtMorphs,
    TngDisperse,
    TngHaloStructure,
    TngApertureMasses,
    TngClusterCoolCore,
    TngClusterRelaxedness,
    TngBlackholeSummary,
    CaesarSimba,
    Fire2Catalog,
    EagleSubfind,
    CamelsCatalog,
    GenericTabular,
}

impl CatalogFamily {
    /// Human-readable display label for UI badges and dossier headers.
    pub fn display_name(self) -> &'static str {
        match self {
            Self::TngGroupCatalog => "TNG Group Catalog",
            Self::TngStellarCircs => "TNG Stellar Circularities",
            Self::TngHiH2 => "TNG HI / H2 Gas",
            Self::TngStellarAssembly => "TNG Stellar Assembly",
            Self::TngSfrCatalog => "TNG SFR Catalog",
            Self::TngMorphsKinematic => "TNG Kinematic Morphologies",
            Self::TngMorphsDeepLearn => "TNG Deep-Learning Morphologies",
            Self::TngSdssPhotometry => "TNG SDSS / UVJ Photometry",
            Self::TngSkirtMorphs => "TNG SKIRT Optical Morphologies",
            Self::TngDisperse => "TNG DisPerSE Cosmic Web",
            Self::TngHaloStructure => "TNG Halo Structure",
            Self::TngApertureMasses => "TNG Aperture Masses",
            Self::TngClusterCoolCore => "TNG-Cluster Cool-Core",
            Self::TngClusterRelaxedness => "TNG-Cluster Relaxedness",
            Self::TngBlackholeSummary => "TNG Blackhole Summary",
            Self::CaesarSimba => "CAESAR / SIMBA",
            Self::Fire2Catalog => "FIRE-2 Catalog",
            Self::EagleSubfind => "EAGLE Subfind",
            Self::CamelsCatalog => "CAMELS Catalog",
            Self::GenericTabular => "Tabular Catalog",
        }
    }

    /// Short key prefix used to disambiguate duplicate column keys across joined tables.
    pub fn short_prefix(self) -> &'static str {
        match self {
            Self::TngGroupCatalog => "subfind",
            Self::TngStellarCircs => "circs",
            Self::TngHiH2 => "hih2",
            Self::TngStellarAssembly => "assembly",
            Self::TngSfrCatalog => "sfr",
            Self::TngMorphsKinematic => "kinmorph",
            Self::TngMorphsDeepLearn => "dlmorph",
            Self::TngSdssPhotometry => "sdss",
            Self::TngSkirtMorphs => "skirt",
            Self::TngDisperse => "disperse",
            Self::TngHaloStructure => "halostruct",
            Self::TngApertureMasses => "aperture",
            Self::TngClusterCoolCore => "coolcore",
            Self::TngClusterRelaxedness => "relaxed",
            Self::TngBlackholeSummary => "bh",
            Self::CaesarSimba => "caesar",
            Self::Fire2Catalog => "fire2",
            Self::EagleSubfind => "eagle",
            Self::CamelsCatalog => "camels",
            Self::GenericTabular => "cat",
        }
    }

    /// Parse from a snake_case or PascalCase string (e.g. from the Python HDF5 bridge).
    pub fn from_str_loose(s: &str) -> Self {
        match s.trim().to_ascii_lowercase().as_str() {
            "tnggroupcatalog" | "tng_group_catalog" | "group_catalog" | "subfind" => {
                Self::TngGroupCatalog
            }
            "tngstellarcircs" | "tng_stellar_circs" | "stellar_circs" => Self::TngStellarCircs,
            "tnghih2" | "tng_hih2" | "hih2_galaxy" | "hih2" => Self::TngHiH2,
            "tngstellarassembly" | "tng_stellar_assembly" | "stellar_assembly" => {
                Self::TngStellarAssembly
            }
            "tngsfrcatalog" | "tng_sfr_catalog" | "sfr_catalog" => Self::TngSfrCatalog,
            "tngmorphskinematic" | "tng_morphs_kinematic" | "morphs_kinematic" => {
                Self::TngMorphsKinematic
            }
            "tngmorphsdeeplearn" | "tng_morphs_deeplearn" | "morphs_deeplearn" => {
                Self::TngMorphsDeepLearn
            }
            "tngsdssphotometry" | "tng_sdss_photometry" | "sdss_photometry" => {
                Self::TngSdssPhotometry
            }
            "tngskirtmorphs" | "tng_skirt_morphs" | "skirt_morphs" | "skirt" => {
                Self::TngSkirtMorphs
            }
            "tngdisperse" | "tng_disperse" | "disperse" => Self::TngDisperse,
            "tnghalostructure" | "tng_halo_structure" | "halo_structure" => Self::TngHaloStructure,
            "tngaperturemasses" | "tng_aperture_masses" | "aperture_masses" => {
                Self::TngApertureMasses
            }
            "tngclustercoolcore" | "tng_cluster_coolcore" | "tng_cluster_cool_core" => {
                Self::TngClusterCoolCore
            }
            "tngclusterrelaxedness" | "tng_cluster_relaxedness" => Self::TngClusterRelaxedness,
            "tngblackholesummary" | "tng_blackhole_summary" | "blackhole_summary" => {
                Self::TngBlackholeSummary
            }
            "caesarsimba" | "caesar_simba" | "caesar" | "simba" => Self::CaesarSimba,
            "fire2catalog" | "fire2_catalog" | "fire2" | "fire" => Self::Fire2Catalog,
            "eaglesubfind" | "eagle_subfind" | "eagle" => Self::EagleSubfind,
            "camelscatalog" | "camels_catalog" | "camels" => Self::CamelsCatalog,
            _ => Self::GenericTabular,
        }
    }
}

/// Logical data type of a catalog column.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CatalogColumnDtype {
    Float64,
    Int64,
    String,
}

/// Descriptive metadata and summary statistics for one catalog column.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CatalogColumnMeta {
    pub key: String,
    pub label: String,
    pub unit: String,
    pub description: String,
    pub family: CatalogFamily,
    pub family_label: String,
    pub log_recommended: bool,
    pub min: Option<f64>,
    pub max: Option<f64>,
    pub finite_count: usize,
    pub dtype: CatalogColumnDtype,
}

/// One column in a catalog table (numeric `f64` vector with NaN for missing, optional int/string).
#[derive(Debug, Clone)]
pub struct CatalogColumn {
    pub meta: CatalogColumnMeta,
    pub values: Vec<f64>,
    pub int_values: Option<Vec<i64>>,
    pub str_values: Option<Vec<String>>,
}

impl CatalogColumn {
    /// Construct a numeric float64 column and compute finite min/max/count automatically.
    pub fn from_f64(
        key: impl Into<String>,
        family: CatalogFamily,
        values: Vec<f64>,
        custom_unit: Option<String>,
        custom_desc: Option<String>,
    ) -> Self {
        let key_str = key.into();
        let (label, default_unit, default_desc, log_rec) = enrich_column_metadata(&key_str, family);
        let (min, max, finite_count) = compute_finite_stats(&values);
        let unit = custom_unit.filter(|u| !u.is_empty()).unwrap_or(default_unit);
        let description = custom_desc.filter(|d| !d.is_empty()).unwrap_or(default_desc);
        Self {
            meta: CatalogColumnMeta {
                key: key_str,
                label,
                unit,
                description,
                family,
                family_label: family.display_name().to_string(),
                log_recommended: log_rec,
                min,
                max,
                finite_count,
                dtype: CatalogColumnDtype::Float64,
            },
            values,
            int_values: None,
            str_values: None,
        }
    }

    /// Construct an integer column (stored as both `f64` for plotting and exact `i64`).
    pub fn from_i64(
        key: impl Into<String>,
        family: CatalogFamily,
        int_values: Vec<i64>,
        custom_unit: Option<String>,
        custom_desc: Option<String>,
    ) -> Self {
        let key_str = key.into();
        let values: Vec<f64> = int_values.iter().map(|&v| v as f64).collect();
        let (label, default_unit, default_desc, log_rec) = enrich_column_metadata(&key_str, family);
        let (min, max, finite_count) = compute_finite_stats(&values);
        let unit = custom_unit.filter(|u| !u.is_empty()).unwrap_or(default_unit);
        let description = custom_desc.filter(|d| !d.is_empty()).unwrap_or(default_desc);
        Self {
            meta: CatalogColumnMeta {
                key: key_str,
                label,
                unit,
                description,
                family,
                family_label: family.display_name().to_string(),
                log_recommended: log_rec,
                min,
                max,
                finite_count,
                dtype: CatalogColumnDtype::Int64,
            },
            values,
            int_values: Some(int_values),
            str_values: None,
        }
    }

    /// Construct a string-label column (NaN numeric values; retained for dossier inspection).
    pub fn from_strings(key: impl Into<String>, family: CatalogFamily, str_values: Vec<String>) -> Self {
        let key_str = key.into();
        let n = str_values.len();
        let (label, default_unit, default_desc, _) = enrich_column_metadata(&key_str, family);
        Self {
            meta: CatalogColumnMeta {
                key: key_str,
                label,
                unit: default_unit,
                description: default_desc,
                family,
                family_label: family.display_name().to_string(),
                log_recommended: false,
                min: None,
                max: None,
                finite_count: 0,
                dtype: CatalogColumnDtype::String,
            },
            values: vec![f64::NAN; n],
            int_values: None,
            str_values: Some(str_values),
        }
    }
}

/// One loaded catalog table ready for standalone querying or multi-table hash-joining.
#[derive(Debug, Clone)]
pub struct CatalogTable {
    pub id: String,
    pub name: String,
    pub path: String,
    pub family: CatalogFamily,
    pub snapshot_num: Option<i32>,
    pub id_column: String,
    pub row_ids: Vec<i64>,
    pub row_count: usize,
    pub columns: Vec<CatalogColumn>,
}

/// Join semantics across loaded catalog tables.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum JoinMode {
    #[default]
    Left,
    Inner,
}

/// Summary of a single catalog attached to a [`JoinedCatalogStore`].
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JoinedCatalogSummary {
    pub id: String,
    pub name: String,
    pub path: String,
    pub family: CatalogFamily,
    pub family_label: String,
    pub snapshot_num: Option<i32>,
    pub id_column: String,
    pub row_count: usize,
    pub matched_rows: usize,
    pub duplicate_id_count: usize,
    pub column_count: usize,
}

/// Optional numeric range filter on a joined column.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ColumnFilter {
    pub column: String,
    #[serde(default)]
    pub min: Option<f64>,
    #[serde(default)]
    pub max: Option<f64>,
}

/// Request payload for `POST /api/catalog/query`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScatterQueryRequest {
    pub x_col: String,
    pub y_col: String,
    #[serde(default)]
    pub color_col: Option<String>,
    #[serde(default)]
    pub x_log: bool,
    #[serde(default)]
    pub y_log: bool,
    #[serde(default)]
    pub color_log: bool,
    #[serde(default)]
    pub filters: Vec<ColumnFilter>,
    #[serde(default)]
    pub max_points: Option<usize>,
}

/// Single scatter point returned to the UI.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScatterPoint {
    pub id: i64,
    pub x: f64,
    pub y: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub color: Option<f64>,
}

/// Adaptive binned median + 16th/84th percentile scatter envelope point.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BinnedMedianPoint {
    pub x_center: f64,
    pub y_median: f64,
    pub y_p16: f64,
    pub y_p84: f64,
    pub count: usize,
}

/// Response payload for `POST /api/catalog/query`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScatterQueryResponse {
    pub points: Vec<ScatterPoint>,
    pub x_meta: CatalogColumnMeta,
    pub y_meta: CatalogColumnMeta,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub color_meta: Option<CatalogColumnMeta>,
    pub x_log: bool,
    pub y_log: bool,
    pub color_log: bool,
    pub pearson_r: Option<f64>,
    pub spearman_rho: Option<f64>,
    pub slope: Option<f64>,
    pub intercept: Option<f64>,
    pub median_y_binned: Vec<BinnedMedianPoint>,
    pub total_matched: usize,
    pub subsampled: bool,
}

/// Single property in a subhalo's supplementary dossier.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DossierField {
    pub key: String,
    pub label: String,
    pub value: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub str_value: Option<String>,
    pub unit: String,
    pub description: String,
}

/// Family-grouped block in a subhalo's supplementary dossier.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DossierFamilyGroup {
    pub family: CatalogFamily,
    pub family_label: String,
    pub table_name: String,
    pub snapshot_num: Option<i32>,
    pub fields: Vec<DossierField>,
}

/// Full joined supplementary dossier for one `SubfindID` / `GroupID`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SubhaloDossier {
    pub subhalo_id: i64,
    pub groups: Vec<DossierFamilyGroup>,
}

/// Column overview response for `GET /api/catalog/columns`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CatalogColumnsOverview {
    pub loaded_count: usize,
    pub row_count: usize,
    pub join_mode: JoinMode,
    pub join_elapsed_ms: f64,
    pub catalogs: Vec<JoinedCatalogSummary>,
    pub columns: Vec<CatalogColumnMeta>,
}

/// Session-scoped joined catalog store holding source tables and the materialized joined columns.
#[derive(Debug, Clone, Default)]
pub struct JoinedCatalogStore {
    pub tables: Vec<CatalogTable>,
    pub join_mode: JoinMode,
    pub row_ids: Vec<i64>,
    id_to_row: FastIdMap,
    pub columns: Vec<CatalogColumn>,
    col_index: HashMap<String, usize>,
    col_table_idx: Vec<usize>,
    pub summaries: Vec<JoinedCatalogSummary>,
    pub join_elapsed_ms: f64,
}

impl JoinedCatalogStore {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn is_empty(&self) -> bool {
        self.tables.is_empty()
    }

    /// Whether the made-up demo tables are joined in: their rows carry real subhalo ids.
    pub fn has_demo(&self) -> bool {
        self.tables.iter().any(|t| t.name.starts_with(DEMO_TABLE_PREFIX))
    }

    pub fn clear(&mut self) {
        self.tables.clear();
        self.row_ids.clear();
        self.id_to_row.clear();
        self.columns.clear();
        self.col_index.clear();
        self.col_table_idx.clear();
        self.summaries.clear();
        self.join_elapsed_ms = 0.0;
    }

    /// Join multiple catalog tables by their `row_ids` (`SubfindID` / `GroupID`) using an
    /// $O(N)$ `HashMap<i64, usize>` index.
    pub fn join_tables(tables: Vec<CatalogTable>, mode: JoinMode) -> Result<Self, String> {
        let t0 = Instant::now();
        if tables.is_empty() {
            return Ok(Self::new());
        }

        // Determine unified row_ids and id_to_row in a minimal number of hash operations.
        let (row_ids, id_to_row, primary_local_map, primary_dup_count): (
            Vec<i64>,
            FastIdMap,
            Vec<usize>,
            usize,
        ) = match mode {
            JoinMode::Left => {
                let cap = tables[0].row_ids.len();
                let mut map: FastIdMap = HashMap::with_capacity_and_hasher(cap, Default::default());
                let mut ids = Vec::with_capacity(cap);
                let mut local_idx = Vec::with_capacity(cap);
                let mut dup_count = 0usize;
                for (i, &id) in tables[0].row_ids.iter().enumerate() {
                    if let std::collections::hash_map::Entry::Vacant(e) = map.entry(id) {
                        let out_row = ids.len();
                        e.insert(out_row);
                        ids.push(id);
                        local_idx.push(i);
                    } else {
                        dup_count += 1;
                    }
                }
                (ids, map, local_idx, dup_count)
            }
            JoinMode::Inner => {
                let sec_sets: Vec<FastIdSet> = tables[1..]
                    .iter()
                    .map(|t| {
                        let mut s: FastIdSet =
                            HashSet::with_capacity_and_hasher(t.row_ids.len(), Default::default());
                        s.extend(t.row_ids.iter().copied());
                        s
                    })
                    .collect();
                let cap = tables[0].row_ids.len();
                let mut seen_primary: FastIdSet =
                    HashSet::with_capacity_and_hasher(cap, Default::default());
                let mut map: FastIdMap = HashMap::with_capacity_and_hasher(cap, Default::default());
                let mut ids = Vec::with_capacity(cap);
                let mut local_idx = Vec::with_capacity(cap);
                let mut dup_count = 0usize;
                for (i, &id) in tables[0].row_ids.iter().enumerate() {
                    if !seen_primary.insert(id) {
                        dup_count += 1;
                        continue;
                    }
                    if sec_sets.iter().all(|s| s.contains(&id)) {
                        let out_row = ids.len();
                        map.insert(id, out_row);
                        ids.push(id);
                        local_idx.push(i);
                    }
                }
                (ids, map, local_idx, dup_count)
            }
        };

        let n_rows = row_ids.len();

        // Precompute key frequency across all tables so unique keys stay concise while duplicates
        // get clean `<family.short_prefix()>.<key>` disambiguation.
        let mut key_counts: HashMap<String, usize> = HashMap::new();
        for tbl in &tables {
            for col in &tbl.columns {
                *key_counts.entry(col.meta.key.clone()).or_insert(0) += 1;
            }
        }

        let mut joined_columns: Vec<CatalogColumn> = Vec::new();
        let mut col_index: HashMap<String, usize> = HashMap::new();
        let mut col_table_idx: Vec<usize> = Vec::new();
        let mut summaries: Vec<JoinedCatalogSummary> = Vec::with_capacity(tables.len());
        let mut seen_summary_ids: HashSet<String> = HashSet::with_capacity(tables.len());

        for (t_idx, tbl) in tables.iter().enumerate() {
            // Single-HashMap scatter mapping: joined_row -> local_row (usize::MAX if unmatched)
            let mut row_mapping: Vec<usize> = vec![usize::MAX; n_rows];
            let mut matched_rows = 0usize;
            let mut duplicate_id_count = 0usize;
            if t_idx == 0 {
                row_mapping.copy_from_slice(&primary_local_map);
                matched_rows = n_rows;
                duplicate_id_count = primary_dup_count;
            } else {
                let mut seen_ids: FastIdSet =
                    HashSet::with_capacity_and_hasher(tbl.row_ids.len(), Default::default());
                for (local_i, &id) in tbl.row_ids.iter().enumerate() {
                    if !seen_ids.insert(id) {
                        duplicate_id_count += 1;
                        continue;
                    }
                    if let Some(&joined_r) = id_to_row.get(&id) {
                        if row_mapping[joined_r] == usize::MAX {
                            row_mapping[joined_r] = local_i;
                            matched_rows += 1;
                        }
                    }
                }
            }

            let prefix = tbl.family.short_prefix();
            for col in &tbl.columns {
                let raw_key = &col.meta.key;
                let mut final_key = if key_counts.get(raw_key).copied().unwrap_or(0) > 1 {
                    format!("{prefix}.{raw_key}")
                } else {
                    raw_key.clone()
                };
                if col_index.contains_key(&final_key) {
                    final_key = format!("{prefix}{t_idx}.{raw_key}");
                    let mut dup_n = 2usize;
                    while col_index.contains_key(&final_key) {
                        final_key = format!("{prefix}{t_idx}_{dup_n}.{raw_key}");
                        dup_n += 1;
                    }
                }

                let src = &col.values;
                let mut vals = Vec::with_capacity(n_rows);
                for &slot in &row_mapping {
                    if slot < src.len() {
                        vals.push(src[slot]);
                    } else {
                        vals.push(f64::NAN);
                    }
                }

                let int_vals = col.int_values.as_ref().map(|src_i| {
                    row_mapping
                        .iter()
                        .map(|&slot| if slot < src_i.len() { src_i[slot] } else { i64::MIN })
                        .collect::<Vec<i64>>()
                });

                let str_vals = col.str_values.as_ref().map(|src_s| {
                    row_mapping
                        .iter()
                        .map(|&slot| {
                            if slot < src_s.len() {
                                src_s[slot].clone()
                            } else {
                                String::new()
                            }
                        })
                        .collect::<Vec<String>>()
                });

                let (min, max, finite_count) = compute_finite_stats(&vals);
                let mut meta = col.meta.clone();
                meta.key = final_key.clone();
                meta.min = min;
                meta.max = max;
                meta.finite_count = finite_count;

                let c_idx = joined_columns.len();
                col_index.insert(final_key, c_idx);
                col_table_idx.push(t_idx);
                joined_columns.push(CatalogColumn {
                    meta,
                    values: vals,
                    int_values: int_vals,
                    str_values: str_vals,
                });
            }

            let mut summary_id = tbl.id.clone();
            if !seen_summary_ids.insert(summary_id.clone()) {
                let mut dup_n = 2usize;
                loop {
                    let candidate = format!("{}#{dup_n}", tbl.id);
                    if seen_summary_ids.insert(candidate.clone()) {
                        summary_id = candidate;
                        break;
                    }
                    dup_n += 1;
                }
            }

            summaries.push(JoinedCatalogSummary {
                id: summary_id,
                name: tbl.name.clone(),
                path: tbl.path.clone(),
                family: tbl.family,
                family_label: tbl.family.display_name().to_string(),
                snapshot_num: tbl.snapshot_num,
                id_column: tbl.id_column.clone(),
                row_count: tbl.row_count,
                matched_rows,
                duplicate_id_count,
                column_count: tbl.columns.len(),
            });
        }

        let join_elapsed_ms = t0.elapsed().as_secs_f64() * 1000.0;
        Ok(Self {
            tables,
            join_mode: mode,
            row_ids,
            id_to_row,
            columns: joined_columns,
            col_index,
            col_table_idx,
            summaries,
            join_elapsed_ms,
        })
    }

    /// Return overview metadata of all loaded catalogs and joined columns.
    pub fn overview(&self) -> CatalogColumnsOverview {
        CatalogColumnsOverview {
            loaded_count: self.tables.len(),
            row_count: self.row_ids.len(),
            join_mode: self.join_mode,
            join_elapsed_ms: self.join_elapsed_ms,
            catalogs: self.summaries.clone(),
            columns: self.columns.iter().map(|c| c.meta.clone()).collect(),
        }
    }

    /// Query scatter points, Pearson r, Spearman rho, linear fit, and binned median envelope.
    pub fn query_scatter(&self, req: &ScatterQueryRequest) -> Result<ScatterQueryResponse, String> {
        let &x_idx = self
            .col_index
            .get(&req.x_col)
            .ok_or_else(|| format!("Unknown X column '{}'", req.x_col))?;
        let &y_idx = self
            .col_index
            .get(&req.y_col)
            .ok_or_else(|| format!("Unknown Y column '{}'", req.y_col))?;
        let color_idx = match req.color_col.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            Some(c_key) => Some(
                *self
                    .col_index
                    .get(c_key)
                    .ok_or_else(|| format!("Unknown Color column '{c_key}'"))?,
            ),
            None => None,
        };

        let mut filter_specs: Vec<(usize, Option<f64>, Option<f64>)> =
            Vec::with_capacity(req.filters.len());
        for f in &req.filters {
            let &idx = self
                .col_index
                .get(&f.column)
                .ok_or_else(|| format!("Unknown filter column '{}'", f.column))?;
            if let Some(lo) = f.min {
                if !lo.is_finite() {
                    return Err(format!("Non-finite min bound for filter column '{}'", f.column));
                }
            }
            if let Some(hi) = f.max {
                if !hi.is_finite() {
                    return Err(format!("Non-finite max bound for filter column '{}'", f.column));
                }
            }
            if let (Some(lo), Some(hi)) = (f.min, f.max) {
                if lo > hi {
                    return Err(format!(
                        "Invalid filter range for column '{}': min ({lo}) > max ({hi})",
                        f.column
                    ));
                }
            }
            filter_specs.push((idx, f.min, f.max));
        }

        let x_col = &self.columns[x_idx];
        let y_col = &self.columns[y_idx];
        let color_col = color_idx.map(|i| &self.columns[i]);

        let max_points = req.max_points.unwrap_or(10_000).clamp(50, 50_000);
        let n = self.row_ids.len();

        let mut matched: Vec<ScatterPoint> = Vec::with_capacity(n.min(max_points));
        'row: for i in 0..n {
            for &(f_idx, f_min, f_max) in &filter_specs {
                let v = self.columns[f_idx].values[i];
                if !v.is_finite() {
                    continue 'row;
                }
                if let Some(lo) = f_min {
                    if v < lo {
                        continue 'row;
                    }
                }
                if let Some(hi) = f_max {
                    if v > hi {
                        continue 'row;
                    }
                }
            }

            let raw_x = x_col.values[i];
            let raw_y = y_col.values[i];
            if !raw_x.is_finite() || !raw_y.is_finite() {
                continue;
            }
            let x = if req.x_log {
                if raw_x <= 0.0 {
                    continue;
                }
                raw_x.log10()
            } else {
                raw_x
            };
            let y = if req.y_log {
                if raw_y <= 0.0 {
                    continue;
                }
                raw_y.log10()
            } else {
                raw_y
            };
            if !x.is_finite() || !y.is_finite() {
                continue;
            }

            let color = if let Some(cc) = color_col {
                let raw_c = cc.values[i];
                if raw_c.is_finite() {
                    if req.color_log {
                        if raw_c > 0.0 {
                            let lc = raw_c.log10();
                            lc.is_finite().then_some(lc)
                        } else {
                            None
                        }
                    } else {
                        Some(raw_c)
                    }
                } else {
                    None
                }
            } else {
                None
            };

            matched.push(ScatterPoint {
                id: self.row_ids[i],
                x,
                y,
                color,
            });
        }

        let total_matched = matched.len();
        let (pearson_r, slope, intercept) = compute_pearson_and_fit(&matched);
        let spearman_rho = compute_spearman_rho(&matched);
        let median_y_binned = compute_binned_medians(&matched, 10);

        let (points, subsampled) = if total_matched > max_points {
            (deterministic_stratified_subsample(&matched, max_points), true)
        } else {
            (matched, false)
        };

        Ok(ScatterQueryResponse {
            points,
            x_meta: x_col.meta.clone(),
            y_meta: y_col.meta.clone(),
            color_meta: color_col.map(|c| c.meta.clone()),
            x_log: req.x_log,
            y_log: req.y_log,
            color_log: req.color_log,
            pearson_r,
            spearman_rho,
            slope,
            intercept,
            median_y_binned,
            total_matched,
            subsampled,
        })
    }

    /// Return every joined property for one `SubfindID` / `GroupID`, grouped by catalog family.
    pub fn get_subhalo_dossier(&self, subhalo_id: i64) -> Option<SubhaloDossier> {
        let &row = self.id_to_row.get(&subhalo_id)?;
        let mut by_table: BTreeMap<usize, Vec<DossierField>> = BTreeMap::new();

        for (c_idx, col) in self.columns.iter().enumerate() {
            let t_idx = self.col_table_idx[c_idx];
            let v = col.values[row];
            let finite_v = if v.is_finite() { Some(v) } else { None };
            let str_v = col
                .str_values
                .as_ref()
                .and_then(|sv| sv.get(row))
                .filter(|s| !s.is_empty())
                .cloned()
                .or_else(|| {
                    finite_v.and_then(|_| {
                        col.int_values
                            .as_ref()
                            .and_then(|iv| iv.get(row))
                            .map(|i| i.to_string())
                    })
                });
            if finite_v.is_none() && str_v.is_none() {
                continue;
            }
            by_table.entry(t_idx).or_default().push(DossierField {
                key: col.meta.key.clone(),
                label: col.meta.label.clone(),
                value: finite_v,
                str_value: str_v,
                unit: col.meta.unit.clone(),
                description: col.meta.description.clone(),
            });
        }

        let mut groups = Vec::with_capacity(by_table.len());
        for (t_idx, fields) in by_table {
            if let Some(tbl) = self.tables.get(t_idx) {
                groups.push(DossierFamilyGroup {
                    family: tbl.family,
                    family_label: tbl.family.display_name().to_string(),
                    table_name: tbl.name.clone(),
                    snapshot_num: tbl.snapshot_num,
                    fields,
                });
            }
        }

        Some(SubhaloDossier { subhalo_id, groups })
    }
}

/// Automatically recognize the astrophysical catalog family from filename and dataset/column names.
pub fn detect_catalog_family(filename: &str, dataset_paths: &[String]) -> CatalogFamily {
    let fname = filename.to_ascii_lowercase();
    let lower_segs: Vec<Vec<String>> = dataset_paths
        .iter()
        .map(|s| {
            s.to_ascii_lowercase()
                .split('/')
                .filter(|seg| !seg.is_empty())
                .map(str::to_string)
                .collect::<Vec<_>>()
        })
        .filter(|segs| !segs.is_empty())
        .collect();
    let has_exact = |needle: &str| {
        lower_segs
            .iter()
            .any(|segs| segs.last().is_some_and(|leaf| leaf == needle) || segs.iter().any(|s| s == needle))
    };
    let has_prefix = |prefix: &str| {
        lower_segs
            .iter()
            .any(|segs| segs.last().is_some_and(|leaf| leaf.starts_with(prefix)))
    };

    // 1. Specific TNG supplementary & cluster catalogs by dataset signatures
    if has_prefix("circabove07") || has_prefix("circtwicebelow0") || fname.contains("stellar_circs") {
        return CatalogFamily::TngStellarCircs;
    }
    if has_prefix("m_h2_")
        || has_exact("m_hi")
        || has_prefix("m_hi_")
        || has_exact("m_neutral_h")
        || has_prefix("m_neutral_h_")
        || fname.contains("hih2")
    {
        return CatalogFamily::TngHiH2;
    }
    if has_exact("stellarmassexsitu")
        || has_exact("stellarmassinsitu")
        || has_exact("nummajormergerstotal")
        || fname.contains("stellar_assembly")
    {
        return CatalogFamily::TngStellarAssembly;
    }
    if has_prefix("sfr_msunperyrs_in_rad")
        || fname.contains("sfr_catalog")
        || fname.contains("sfr_cat")
    {
        return CatalogFamily::TngSfrCatalog;
    }
    if has_exact("f_cold_disk")
        || has_exact("kappa_rot")
        || fname.contains("morphs_kinematic")
        || fname.contains("kinematic_decomp")
    {
        return CatalogFamily::TngMorphsKinematic;
    }
    if has_exact("p_late")
        || has_exact("t_type")
        || fname.contains("morphs_deeplearn")
        || fname.contains("deeplearn")
    {
        return CatalogFamily::TngMorphsDeepLearn;
    }
    if has_prefix("subhalo_stellarphot")
        || fname.contains("sdss_phot")
        || fname.contains("photometry")
    {
        return CatalogFamily::TngSdssPhotometry;
    }
    if ((has_exact("gini") || has_prefix("gini_")) && (has_exact("m20") || has_prefix("m20_")))
        || has_exact("sersic_n")
        || has_prefix("sersic_n_")
        || fname.contains("skirt")
    {
        return CatalogFamily::TngSkirtMorphs;
    }
    if has_exact("d_skel")
        || has_prefix("d_saddle")
        || has_exact("d_minima")
        || fname.contains("disperse")
    {
        return CatalogFamily::TngDisperse;
    }
    if has_exact("t_cool_0")
        || has_prefix("t_cool_0_")
        || has_exact("tcool_0")
        || has_prefix("tcool_0_")
        || has_exact("k_0")
        || has_exact("k0")
        || has_prefix("k0_kev")
        || has_exact("c_sb")
        || fname.contains("coolcore")
        || fname.contains("cool_core")
    {
        return CatalogFamily::TngClusterCoolCore;
    }
    if has_exact("f_sub")
        || has_exact("offset_com")
        || has_exact("virial_ratio")
        || fname.contains("relaxedness")
        || fname.contains("relaxed")
    {
        return CatalogFamily::TngClusterRelaxedness;
    }
    if has_exact("c200c")
        || has_exact("spin_bullock")
        || fname.contains("halo_structure")
    {
        return CatalogFamily::TngHaloStructure;
    }
    if has_exact("m_star_30kpc")
        || has_exact("m_tot_30kpc")
        || fname.contains("aperture_mass")
    {
        return CatalogFamily::TngApertureMasses;
    }
    if has_prefix("bh_cumegy")
        || has_exact("id_out")
        || has_exact("lambda_edd")
        || fname.contains("blackhole")
        || fname.contains("bh_summary")
    {
        return CatalogFamily::TngBlackholeSummary;
    }

    // 2. Multi-simulation catalogs: CAESAR/SIMBA, EAGLE, FIRE-2, TNG Group Catalog, CAMELS
    if has_exact("galaxy_data")
        || has_exact("halo_data")
        || has_exact("caesar_galaxy_index")
        || fname.contains("caesar")
        || fname.contains("simba")
    {
        return CatalogFamily::CaesarSimba;
    }
    if fname.contains("eagle")
        || (has_exact("subfind") && has_exact("aperture"))
        || has_exact("groupnumber")
    {
        return CatalogFamily::EagleSubfind;
    }
    if fname.contains("fire")
        || fname.contains("m12i")
        || fname.contains("m12f")
        || fname.contains("m12m")
        || has_exact("formed_mass_msun")
        || has_exact("mean_sfr_msun_per_yr")
    {
        return CatalogFamily::Fire2Catalog;
    }
    if fname.contains("fof_subhalo_tab")
        || fname.contains("groups_")
        || has_exact("subhalomasstype")
        || has_exact("group_m_crit200")
        || has_exact("subhalosfr")
        || has_exact("subhalogasmetallicity")
    {
        return CatalogFamily::TngGroupCatalog;
    }
    if fname.contains("camels")
        || (has_exact("a_sn1") && has_exact("a_agn1"))
        || has_exact("camels_suite")
    {
        return CatalogFamily::CamelsCatalog;
    }

    CatalogFamily::GenericTabular
}

/// Provide human-readable label, physical unit, astrophysical description, and log-axis hint
/// for known TNG supplementary, Subfind, CAESAR/SIMBA, FIRE-2, and EAGLE column keys.
pub fn enrich_column_metadata(
    raw_key: &str,
    _family: CatalogFamily,
) -> (String, String, String, bool) {
    let k = raw_key.trim();
    let lower = k.to_ascii_lowercase();

    match lower.as_str() {
        // Group Catalog / Subfind
        "subhalomassstellar" | "m_star" | "mstar_msun" => (
            "Stellar Mass (M_star)".into(),
            "Msun".into(),
            "Total stellar mass bound to the subhalo (PartType4)".into(),
            true,
        ),
        "subhalomasshalo200c" | "group_m_crit200" | "m200c_msun" | "m200c" => (
            "Virial Mass (M200c)".into(),
            "Msun".into(),
            "Halo mass within R200c (mean density 200x critical)".into(),
            true,
        ),
        "group_m_crit500" | "m500c_msun" | "m500c" => (
            "Halo Mass (M500c)".into(),
            "Msun".into(),
            "Halo mass within R500c (mean density 500x critical)".into(),
            true,
        ),
        "group_r_crit200" | "r200c_kpc" | "r200c" => (
            "Virial Radius (R200c)".into(),
            "kpc".into(),
            "Physical virial radius enclosing 200x critical density".into(),
            true,
        ),
        "r500c_kpc" | "r500c" => (
            "Radius (R500c)".into(),
            "kpc".into(),
            "Physical radius enclosing 500x critical density".into(),
            true,
        ),
        "m_gas" | "mgas_msun" => (
            "Gas Mass (M_gas)".into(),
            "Msun".into(),
            "Total gas mass bound to the subhalo (PartType0)".into(),
            true,
        ),
        "m_dm" => (
            "Dark Matter Mass (M_DM)".into(),
            "Msun".into(),
            "Total dark matter mass bound to the subhalo (PartType1)".into(),
            true,
        ),
        "m_bh" | "subhalobhmass" | "mbh_msun" => (
            "SMBH Mass (M_BH)".into(),
            "Msun".into(),
            "Supermassive black hole mass in the subhalo".into(),
            true,
        ),
        "subhalosfr" | "sfr_msun_yr" | "sfr" => (
            "Star Formation Rate".into(),
            "Msun/yr".into(),
            "Instantaneous gas star formation rate".into(),
            true,
        ),
        "subhalogasmetallicity" => (
            "Gas Metallicity (Z_gas)".into(),
            "Z_sun".into(),
            "Mass-weighted gas-phase metallicity".into(),
            true,
        ),
        "subhalohalfmassradstars" | "r_half_star" => (
            "Stellar Half-Mass Radius".into(),
            "kpc".into(),
            "3D radius enclosing half of the subhalo stellar mass".into(),
            true,
        ),
        "subhalohalfmassrad" => (
            "Total Half-Mass Radius".into(),
            "kpc".into(),
            "3D radius enclosing half of the total bound subhalo mass".into(),
            true,
        ),
        "subhalomass" => (
            "Total Subhalo Mass".into(),
            "Msun".into(),
            "Total mass bound to the subhalo".into(),
            true,
        ),
        "subhalomassinrad" => (
            "Total Mass within 2 R_1/2,*".into(),
            "Msun".into(),
            "Total bound mass within twice the stellar half-mass radius".into(),
            true,
        ),
        "m_star_in_rad" => (
            "Stellar Mass within 2 R_1/2,*".into(),
            "Msun".into(),
            "Stellar mass within twice the stellar half-mass radius".into(),
            true,
        ),
        "m_gas_in_rad" => (
            "Gas Mass within 2 R_1/2,*".into(),
            "Msun".into(),
            "Gas mass within twice the stellar half-mass radius".into(),
            true,
        ),
        "m_dm_in_rad" => (
            "DM Mass within 2 R_1/2,*".into(),
            "Msun".into(),
            "Dark matter mass within twice the stellar half-mass radius".into(),
            true,
        ),
        "m_bh_in_rad" => (
            "SMBH Mass within 2 R_1/2,*".into(),
            "Msun".into(),
            "Black hole mass within twice the stellar half-mass radius".into(),
            true,
        ),
        "subhalobhmdot" | "mdot_bh_msun_yr" => (
            "SMBH Accretion Rate (Mdot_BH)".into(),
            "Msun/yr".into(),
            "Instantaneous Bondi black hole mass accretion rate".into(),
            true,
        ),
        "group_r_mean200" => (
            "Mean Overdensity Radius (R200m)".into(),
            "kpc".into(),
            "Physical radius enclosing 200x mean background density".into(),
            true,
        ),
        "group_r_tophat200" => (
            "Virial Top-Hat Radius (R_vir)".into(),
            "kpc".into(),
            "Physical spherical top-hat virial radius".into(),
            true,
        ),
        // Stellar Circularities (Genel+15)
        "circabove07frac" => (
            "Disk Fraction f(eps > 0.7)".into(),
            "fraction".into(),
            "Stellar mass fraction on circular orbits with circularity eps > 0.7 (Genel+15)".into(),
            false,
        ),
        "circabove07minusbelowneg07frac" => (
            "Net Disk Fraction f(>0.7)-f(<-0.7)".into(),
            "fraction".into(),
            "Counter-rotation-subtracted thin-disk stellar fraction".into(),
            false,
        ),
        "circtwicebelow0frac" => (
            "Bulge Fraction 2*f(eps < 0)".into(),
            "fraction".into(),
            "Dispersion-supported bulge/spheroid mass fraction".into(),
            false,
        ),
        "specificangmom" => (
            "Specific Angular Momentum (j_star)".into(),
            "kpc km/s".into(),
            "Stellar specific angular momentum within 2 R_1/2".into(),
            true,
        ),
        "axisratio_b_a" | "shape_b_a" => (
            "Axis Ratio (b/a)".into(),
            "ratio".into(),
            "Intermediate-to-major reduced inertia tensor axis ratio".into(),
            false,
        ),
        "axisratio_c_a" | "shape_c_a" => (
            "Axis Ratio (c/a)".into(),
            "ratio".into(),
            "Minor-to-major reduced inertia tensor axis ratio (flatness)".into(),
            false,
        ),
        "triaxiality" => (
            "Triaxiality T".into(),
            "dimensionless".into(),
            "Stellar shape triaxiality T = (1 - (b/a)^2) / (1 - (c/a)^2)".into(),
            false,
        ),
        // HI / H2 (Diemer+18/19)
        "m_hi" => (
            "Atomic Hydrogen Mass (M_HI)".into(),
            "Msun".into(),
            "Total atomic neutral hydrogen mass (Diemer+18/19)".into(),
            true,
        ),
        "m_h2_gk11" => (
            "Molecular H2 Mass (GK11)".into(),
            "Msun".into(),
            "Molecular hydrogen mass using Gnedin & Kravtsov (2011) shielding model".into(),
            true,
        ),
        "m_h2_k13" => (
            "Molecular H2 Mass (K13)".into(),
            "Msun".into(),
            "Molecular hydrogen mass using Krumholz (2013) model".into(),
            true,
        ),
        "m_h2_gd14" => (
            "Molecular H2 Mass (GD14)".into(),
            "Msun".into(),
            "Molecular hydrogen mass using Gnedin & Draine (2014) model".into(),
            true,
        ),
        "m_h2_br06" => (
            "Molecular H2 Mass (BR06)".into(),
            "Msun".into(),
            "Molecular hydrogen mass using Blitz & Rosolowsky (2006) pressure model".into(),
            true,
        ),
        "m_neutral_h" => (
            "Neutral Hydrogen Mass (HI+H2)".into(),
            "Msun".into(),
            "Combined neutral atomic + molecular hydrogen mass".into(),
            true,
        ),
        "f_h2" => (
            "Molecular Gas Fraction (f_H2)".into(),
            "fraction".into(),
            "Molecular fraction M_H2 / (M_HI + M_H2)".into(),
            false,
        ),
        "log_mh2_mhi" => (
            "log10(M_H2 / M_HI)".into(),
            "dex".into(),
            "Logarithmic molecular-to-atomic hydrogen mass ratio".into(),
            false,
        ),
        "r_hi" => (
            "HI Disk Radius (R_HI)".into(),
            "kpc".into(),
            "Characteristic atomic hydrogen disk radius".into(),
            true,
        ),
        "r_h2" => (
            "H2 Disk Radius (R_H2)".into(),
            "kpc".into(),
            "Characteristic molecular hydrogen disk radius".into(),
            true,
        ),
        // Stellar Assembly (Rodriguez-Gomez+16)
        "stellarmassinsitu" => (
            "In-Situ Stellar Mass".into(),
            "Msun".into(),
            "Stellar mass formed in-situ along the main progenitor branch".into(),
            true,
        ),
        "stellarmassexsitu" => (
            "Ex-Situ Stellar Mass".into(),
            "Msun".into(),
            "Accreted stellar mass stripped from merged satellites".into(),
            true,
        ),
        "exsitufrac" => (
            "Ex-Situ Fraction (f_ex-situ)".into(),
            "fraction".into(),
            "Accreted stellar mass fraction M_*,ex / M_* (Rodriguez-Gomez+16)".into(),
            false,
        ),
        "nummergerstotal" => (
            "Total Mergers (N_mergers)".into(),
            "count".into(),
            "Cumulative number of resolved galaxy mergers".into(),
            false,
        ),
        "nummajormergerstotal" => (
            "Major Mergers (mu >= 1/4)".into(),
            "count".into(),
            "Cumulative number of major mergers (mass ratio >= 1:4)".into(),
            false,
        ),
        // DisPerSE Cosmic Web (Duckworth+20)
        "d_skel" => (
            "Distance to Filament (d_skel)".into(),
            "cMpc/h".into(),
            "3D Euclidean distance to nearest DisPerSE cosmic-web filament".into(),
            true,
        ),
        "d_node" => (
            "Distance to Node (d_node)".into(),
            "cMpc/h".into(),
            "3D distance to nearest cosmic-web critical maximum (node/cluster)".into(),
            true,
        ),
        "d_saddle_1" => (
            "Distance to 1-Saddle (d_sad1)".into(),
            "cMpc/h".into(),
            "3D distance to nearest DisPerSE filament saddle point".into(),
            true,
        ),
        "d_minima" => (
            "Distance to Void Center (d_min)".into(),
            "cMpc/h".into(),
            "3D distance to nearest DisPerSE cosmic void minimum".into(),
            true,
        ),
        // TNG-Cluster Cool-Core & Relaxedness (Lehle+24, Nelson+24)
        "k0_kev_cm2" | "k0" => (
            "Central Entropy (K_0)".into(),
            "keV cm^2".into(),
            "Core ICM entropy within r < 0.012 R500c (Strong CC < 30 keV cm^2)".into(),
            true,
        ),
        "t_cool_0_gyr" | "tcool_0" => (
            "Central Cooling Time (t_cool,0)".into(),
            "Gyr".into(),
            "Core radiative cooling time (Strong CC < 1 Gyr; Weak CC 1-7.7 Gyr)".into(),
            true,
        ),
        "c_sb" => (
            "SB Concentration (c_SB)".into(),
            "ratio".into(),
            "X-ray surface brightness concentration S_X(<40 kpc)/S_X(<400 kpc)".into(),
            false,
        ),
        "delta_r" | "offset_com" => (
            "CoM Offset (Delta r / R200c)".into(),
            "R200c".into(),
            "Potential-minimum to center-of-mass offset (Relaxed < 0.07)".into(),
            false,
        ),
        "f_sub" => (
            "Substructure Fraction (f_sub)".into(),
            "fraction".into(),
            "Mass fraction in bound subhalos (Relaxed < 0.10)".into(),
            false,
        ),
        // SKIRT / Morphological / Photometry
        "gini" => (
            "Gini Coefficient".into(),
            "dimensionless".into(),
            "Lotz+04 Gini non-parametric flux inequality statistic".into(),
            false,
        ),
        "m20" => (
            "M_20 Moment".into(),
            "dex".into(),
            "Second-order moment of the brightest 20% galaxy pixels (Lotz+04)".into(),
            false,
        ),
        "sersic_n" => (
            "Sersic Index (n)".into(),
            "dimensionless".into(),
            "1D/2D Sersic surface brightness profile index".into(),
            false,
        ),
        "kappa_rot" => (
            "Rotational Support (kappa_rot)".into(),
            "fraction".into(),
            "Fraction of stellar kinetic energy in ordered rotation (Sales+12)".into(),
            false,
        ),
        "g_minus_r" => (
            "SDSS Color (g - r)".into(),
            "mag".into(),
            "Rest-frame dust-attenuated SDSS (g - r) color".into(),
            false,
        ),
        // SIMBA / FIRE-2 helpers
        "bh_fedd" => (
            "Eddington Ratio (f_Edd)".into(),
            "dimensionless".into(),
            "SMBH accretion rate relative to Eddington limit".into(),
            true,
        ),
        "ssfr_yr" => (
            "Specific SFR (sSFR)".into(),
            "yr^-1".into(),
            "Star formation rate per unit stellar mass".into(),
            true,
        ),
        "formed_mass_msun" => (
            "Formed Stellar Mass".into(),
            "Msun".into(),
            "Stellar mass formed during time interval".into(),
            true,
        ),
        "mean_sfr_msun_per_yr" => (
            "Interval Mean SFR".into(),
            "Msun/yr".into(),
            "Time-averaged star formation rate over interval".into(),
            false,
        ),
        _ => {
            // Heuristic unit & log recommendation from column naming conventions
            let is_already_log = lower.starts_with("log10_") || lower.starts_with("log_");
            let unit = if is_already_log {
                "dex"
            } else if lower.contains("msun_per_yr")
                || lower.contains("msun_yr")
                || lower.contains("msunperyr")
                || lower.contains("msun/yr")
            {
                "Msun/yr"
            } else if lower.contains("msun") {
                let per_h = unit_has_per_h(&lower, "msun");
                let scaled_1e10 = has_1e10_before_msun(&lower);
                match (scaled_1e10, per_h) {
                    (true, true) => "1e10 Msun/h",
                    (true, false) => "1e10 Msun",
                    (false, true) => "Msun/h",
                    (false, false) => "Msun",
                }
            } else if lower.contains("ckpc") {
                if unit_has_per_h(&lower, "ckpc") {
                    "ckpc/h"
                } else {
                    "ckpc"
                }
            } else if lower.contains("kpc") {
                if unit_has_per_h(&lower, "kpc") {
                    "kpc/h"
                } else {
                    "kpc"
                }
            } else if lower.contains("cmpc") {
                if unit_has_per_h(&lower, "cmpc") {
                    "cMpc/h"
                } else {
                    "cMpc"
                }
            } else if lower.contains("mpc") {
                if unit_has_per_h(&lower, "mpc") {
                    "Mpc/h"
                } else {
                    "Mpc"
                }
            } else if lower.contains("gyr") {
                "Gyr"
            } else if lower.contains("myr") {
                "Myr"
            } else if lower.contains("kms") || lower.contains("km_s") {
                "km/s"
            } else if lower.starts_with("mag_") || lower.starts_with("phot_") {
                "mag"
            } else if lower.contains("frac") {
                "fraction"
            } else {
                ""
            };
            let log_rec = !is_already_log
                && (lower.contains("mass")
                    || lower.starts_with("m_")
                    || lower.starts_with("mstar")
                    || lower.starts_with("mgas")
                    || lower.starts_with("mbh")
                    || lower.starts_with("m200")
                    || lower.starts_with("m500")
                    || lower.contains("sfr"));
            (
                k.replace('_', " "),
                unit.to_string(),
                format!("Catalog column `{k}`"),
                log_rec,
            )
        }
    }
}

fn unit_has_per_h(lower: &str, token: &str) -> bool {
    let mut search = lower;
    while let Some(pos) = search.find(token) {
        let after = &search[pos + token.len()..];
        for suffix in ["/h", "_h", "_per_h", "perh"] {
            if let Some(rest) = after.strip_prefix(suffix) {
                if !rest.starts_with(|c: char| c.is_ascii_alphanumeric()) {
                    return true;
                }
            }
        }
        search = after;
    }
    false
}

fn has_1e10_before_msun(lower: &str) -> bool {
    let Some(msun_pos) = lower.find("msun") else {
        return false;
    };
    let prefix = lower[..msun_pos].trim_end_matches([' ', '_', '*', '(', '[']);
    for marker in ["1e10", "10^10"] {
        if let Some(rest) = prefix.strip_suffix(marker) {
            if rest.is_empty() || !rest.ends_with(|c: char| c.is_ascii_alphanumeric()) {
                return true;
            }
        }
    }
    false
}

/// Maximum CSV/TSV catalog file size read from disk (128 MiB).
const MAX_CSV_CATALOG_BYTES: u64 = 128 * 1024 * 1024;
/// Maximum column count accepted by the CSV/TSV catalog loader.
const MAX_CSV_CATALOG_COLS: usize = 4_096;
/// Maximum row count accepted by the CSV/TSV catalog loader.
const MAX_CSV_CATALOG_ROWS: usize = 2_000_000;
/// Maximum total cell count (`n_rows * n_cols`) accepted by the CSV/TSV catalog loader.
const MAX_CSV_CATALOG_CELLS: usize = 50_000_000;

/// Pure-Rust RFC-4180 CSV/TSV catalog loader with automatic delimiter, ID column, and family detection.
pub fn load_csv_catalog(path: &Path) -> Result<CatalogTable, String> {
    use std::io::Read;

    let file = std::fs::File::open(path)
        .map_err(|e| format!("Failed to read catalog '{}': {e}", path.display()))?;
    if let Ok(meta) = file.metadata() {
        if meta.len() > MAX_CSV_CATALOG_BYTES {
            return Err(format!(
                "Catalog '{}' size ({} bytes) exceeds maximum allowed ({MAX_CSV_CATALOG_BYTES} bytes)",
                path.display(),
                meta.len()
            ));
        }
    }
    let mut content = String::new();
    file.take(MAX_CSV_CATALOG_BYTES.saturating_add(1))
        .read_to_string(&mut content)
        .map_err(|e| format!("Failed to read catalog '{}': {e}", path.display()))?;
    if (content.len() as u64) > MAX_CSV_CATALOG_BYTES {
        return Err(format!(
            "Catalog '{}' exceeds maximum allowed size ({MAX_CSV_CATALOG_BYTES} bytes)",
            path.display()
        ));
    }
    let name = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("catalog.csv")
        .to_string();
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let delimiter = if ext == "tsv" || ext == "tab" {
        '\t'
    } else {
        detect_delimiter(&content)
    };
    parse_csv_catalog_str(&name, &path.to_string_lossy(), &content, delimiter)
}

fn detect_delimiter(content: &str) -> char {
    let content = content.trim_start_matches('\u{feff}');
    for line in content.lines() {
        let trimmed = line.trim().trim_start_matches('\u{feff}');
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let mut in_quotes = false;
        let mut at_field_start = true;
        let mut tabs = 0usize;
        let mut commas = 0usize;
        let mut chars = trimmed.chars().peekable();
        while let Some(ch) = chars.next() {
            if in_quotes {
                if ch == '"' {
                    if chars.peek() == Some(&'"') {
                        chars.next();
                    } else {
                        in_quotes = false;
                    }
                }
            } else if ch == '"' && at_field_start {
                in_quotes = true;
                at_field_start = false;
            } else if ch == '\t' {
                tabs += 1;
                at_field_start = true;
            } else if ch == ',' {
                commas += 1;
                at_field_start = true;
            } else if !ch.is_whitespace() {
                at_field_start = false;
            }
        }
        return if tabs > commas { '\t' } else { ',' };
    }
    ','
}

/// Push a completed CSV/TSV record while enforcing row, column, and cell ceilings incrementally.
fn push_delimited_record(
    name: &str,
    records: &mut Vec<Vec<String>>,
    row: &mut Vec<String>,
    header_cols: &mut Option<usize>,
    total_cells: &mut usize,
) -> Result<(), String> {
    if row.len() == 1 && row[0].trim().is_empty() {
        row.clear();
        return Ok(());
    }
    if row[0].trim_start().starts_with('#') {
        row.clear();
        return Ok(());
    }
    let cols = row.len();
    if cols > MAX_CSV_CATALOG_COLS {
        return Err(format!(
            "Catalog '{name}' has {cols} columns, exceeding maximum allowed ({MAX_CSV_CATALOG_COLS})"
        ));
    }
    let next_total_cells = total_cells
        .checked_add(cols)
        .filter(|&c| c <= MAX_CSV_CATALOG_CELLS)
        .ok_or_else(|| {
            format!(
                "Catalog '{name}' exceeds maximum allowed cell count ({MAX_CSV_CATALOG_CELLS})"
            )
        })?;
    match *header_cols {
        None => {
            *header_cols = Some(cols);
        }
        Some(n_cols) => {
            let n_rows = records.len(); // existing records = 1 header + (n_rows - 1) data rows -> including this row, n_rows data rows
            if n_rows > MAX_CSV_CATALOG_ROWS {
                return Err(format!(
                    "Catalog '{name}' has {n_rows} rows, exceeding maximum allowed ({MAX_CSV_CATALOG_ROWS})"
                ));
            }
            if n_cols
                .checked_mul(n_rows)
                .is_none_or(|cells| cells > MAX_CSV_CATALOG_CELLS)
            {
                return Err(format!(
                    "Catalog '{name}' dimensions ({n_rows} rows x {n_cols} cols) exceed maximum allowed cell count ({MAX_CSV_CATALOG_CELLS})"
                ));
            }
        }
    }
    *total_cells = next_total_cells;
    records.push(std::mem::take(row));
    Ok(())
}

/// Parse RFC-4180 CSV/TSV records handling quoted commas, `""` escapes, and embedded newlines.
fn parse_delimited_records(
    name: &str,
    content: &str,
    delimiter: char,
) -> Result<Vec<Vec<String>>, String> {
    let mut records: Vec<Vec<String>> = Vec::new();
    let mut row: Vec<String> = Vec::new();
    let mut field = String::new();
    let mut in_quotes = false;
    let mut quote_closed = false;
    let mut at_field_start = true;
    let mut header_cols: Option<usize> = None;
    let mut total_cells: usize = 0;
    let mut chars = content.chars().peekable();

    while let Some(ch) = chars.next() {
        if in_quotes {
            if ch == '"' {
                if chars.peek() == Some(&'"') {
                    chars.next();
                    field.push('"');
                } else {
                    in_quotes = false;
                    quote_closed = true;
                }
            } else {
                field.push(ch);
            }
        } else if ch == delimiter {
            if row.len() >= MAX_CSV_CATALOG_COLS {
                return Err(format!(
                    "Catalog '{name}' has >{MAX_CSV_CATALOG_COLS} columns, exceeding maximum allowed ({MAX_CSV_CATALOG_COLS})"
                ));
            }
            row.push(std::mem::take(&mut field));
            quote_closed = false;
            at_field_start = true;
        } else if ch == '\n' {
            row.push(std::mem::take(&mut field));
            push_delimited_record(
                name,
                &mut records,
                &mut row,
                &mut header_cols,
                &mut total_cells,
            )?;
            quote_closed = false;
            at_field_start = true;
        } else if ch == '\r' {
            if chars.peek() == Some(&'\n') {
                chars.next();
            }
            row.push(std::mem::take(&mut field));
            push_delimited_record(
                name,
                &mut records,
                &mut row,
                &mut header_cols,
                &mut total_cells,
            )?;
            quote_closed = false;
            at_field_start = true;
        } else if quote_closed {
            if ch.is_whitespace() {
                continue;
            }
            return Err(format!(
                "Catalog '{name}' has unexpected character '{ch}' after closing quote"
            ));
        } else if ch == '"' && at_field_start {
            in_quotes = true;
            at_field_start = false;
        } else {
            if ch == '\u{feff}' && at_field_start {
                continue;
            }
            field.push(ch);
            if !ch.is_whitespace() {
                at_field_start = false;
            }
        }
    }

    if in_quotes {
        return Err(format!(
            "Catalog '{name}' has an unterminated quoted field"
        ));
    }

    if !field.is_empty() || !row.is_empty() {
        row.push(field);
        push_delimited_record(
            name,
            &mut records,
            &mut row,
            &mut header_cols,
            &mut total_cells,
        )?;
    }

    Ok(records)
}

const ID_COLUMN_CANDIDATES: &[&str] = &[
    "subfindid",
    "subfind_id",
    "subhalo_id",
    "subhaloid",
    "id_subhalo",
    "groupid",
    "group_id",
    "caesar_galaxy_index",
    "galaxy_id",
    "halo_id",
    "halo_index",
    "id",
];

/// Parse a CSV/TSV catalog string into a [`CatalogTable`].
pub fn parse_csv_catalog_str(
    name: &str,
    path: &str,
    content: &str,
    delimiter: char,
) -> Result<CatalogTable, String> {
    let content = content.trim_start_matches('\u{feff}');
    let records = parse_delimited_records(name, content, delimiter)?;
    if records.len() < 2 {
        return Err(format!(
            "Catalog '{name}' must have a header row and at least one data row"
        ));
    }

    let headers: Vec<String> = records[0]
        .iter()
        .enumerate()
        .map(|(i, h)| {
            let cleaned = h.trim().trim_start_matches('\u{feff}').to_string();
            if cleaned.is_empty() {
                format!("col_{i}")
            } else {
                cleaned
            }
        })
        .collect();
    let n_cols = headers.len();
    let data_rows = &records[1..];
    let n_rows = data_rows.len();

    let family = detect_catalog_family(name, &headers);
    let snapshot_num = infer_snapshot_from_name(name);

    // Detect ID column
    let mut id_col_idx: Option<usize> = None;
    for candidate in ID_COLUMN_CANDIDATES {
        if let Some(pos) = headers
            .iter()
            .position(|h| h.to_ascii_lowercase() == *candidate)
        {
            id_col_idx = Some(pos);
            break;
        }
    }

    let (id_column, row_ids) = if let Some(idx) = id_col_idx {
        let mut parsed_ids = Vec::with_capacity(n_rows);
        for (r_idx, rec) in data_rows.iter().enumerate() {
            let raw = rec.get(idx).map(|s| s.trim()).unwrap_or("");
            if let Some(iv) = parse_exact_row_id(raw) {
                parsed_ids.push(iv);
            } else {
                return Err(format!(
                    "Catalog '{name}' ID column '{}' contains invalid, missing, non-finite, fractional, or imprecise ID '{raw}' at data row {}",
                    headers[idx],
                    r_idx + 1
                ));
            }
        }
        (headers[idx].clone(), parsed_ids)
    } else {
        ("row_index".to_string(), (0..n_rows as i64).collect())
    };

    // Parse each column (numeric vs boolean vs string)
    let mut columns = Vec::with_capacity(n_cols);
    for (c, key) in headers.iter().enumerate() {
        let mut numeric_vals = Vec::with_capacity(n_rows);
        let mut int_vals = Vec::with_capacity(n_rows);
        let mut all_int = true;
        let mut numeric_hits = 0usize;
        let mut non_empty = 0usize;

        for rec in data_rows {
            let raw = rec.get(c).map(|s| s.trim()).unwrap_or("");
            if raw.is_empty()
                || raw.eq_ignore_ascii_case("nan")
                || raw.eq_ignore_ascii_case("na")
                || raw.eq_ignore_ascii_case("null")
                || raw.eq_ignore_ascii_case("none")
                || raw == "--"
            {
                numeric_vals.push(f64::NAN);
                int_vals.push(i64::MIN);
                all_int = false;
                continue;
            }
            non_empty += 1;
            if let Ok(iv) = raw.parse::<i64>() {
                numeric_vals.push(iv as f64);
                int_vals.push(iv);
                numeric_hits += 1;
            } else if let Ok(fv) = raw.parse::<f64>() {
                all_int = false;
                if fv.is_finite() {
                    numeric_vals.push(fv);
                    numeric_hits += 1;
                } else {
                    numeric_vals.push(f64::NAN);
                }
                int_vals.push(i64::MIN);
            } else if raw.eq_ignore_ascii_case("true") {
                numeric_vals.push(1.0);
                int_vals.push(1);
                numeric_hits += 1;
            } else if raw.eq_ignore_ascii_case("false") {
                numeric_vals.push(0.0);
                int_vals.push(0);
                numeric_hits += 1;
            } else {
                all_int = false;
                numeric_vals.push(f64::NAN);
                int_vals.push(i64::MIN);
            }
        }

        if non_empty > 0 && numeric_hits * 2 >= non_empty {
            if all_int && non_empty == n_rows {
                columns.push(CatalogColumn::from_i64(key.clone(), family, int_vals, None, None));
            } else {
                columns.push(CatalogColumn::from_f64(
                    key.clone(),
                    family,
                    numeric_vals,
                    None,
                    None,
                ));
            }
        } else {
            // Skip gigantic multiline repr blobs (> 180 chars on average or any cell > 64 KiB) to keep memory lean
            let total_chars: usize = data_rows
                .iter()
                .take(16)
                .map(|r| r.get(c).map(|s| s.len()).unwrap_or(0))
                .sum();
            let avg_len = total_chars / data_rows.len().clamp(1, 16);
            let max_cell_len = data_rows
                .iter()
                .map(|r| r.get(c).map(|s| s.len()).unwrap_or(0))
                .max()
                .unwrap_or(0);
            if avg_len <= 180 && max_cell_len <= 65_536 {
                let strs: Vec<String> = data_rows
                    .iter()
                    .map(|r| r.get(c).map(|s| s.trim().to_string()).unwrap_or_default())
                    .collect();
                columns.push(CatalogColumn::from_strings(key.clone(), family, strs));
            }
        }
    }

    Ok(CatalogTable {
        id: format!("{}:{name}", family.short_prefix()),
        name: name.to_string(),
        path: path.to_string(),
        family,
        snapshot_num,
        id_column,
        row_ids,
        row_count: n_rows,
        columns,
    })
}

/// Extract snapshot integer (e.g. `99` from `fof_subhalo_tab_099.0.hdf5` or `snap600`).
pub fn infer_snapshot_from_name(name: &str) -> Option<i32> {
    let lower = name.to_ascii_lowercase();
    for marker in ["snapshot_", "snap_", "snap", "tab_", "_"] {
        let mut search = lower.as_str();
        while let Some(pos) = search.find(marker) {
            let after = &search[pos + marker.len()..];
            let digits: String = after.chars().take_while(|c| c.is_ascii_digit()).collect();
            if (2..=4).contains(&digits.len()) {
                if let Ok(n) = digits.parse::<i32>() {
                    if n <= 1000 {
                        return Some(n);
                    }
                }
            }
            search = &search[pos + marker.len()..];
        }
    }
    None
}

fn parse_exact_row_id(raw: &str) -> Option<i64> {
    if let Ok(iv) = raw.parse::<i64>() {
        return Some(iv);
    }

    // Strictly parse decimal/scientific notation without float rounding so fractional,
    // empty-integer (`+.0`/`-.0`), and underflowing (`1e-400`) strings never alias to integers.
    let (neg, unsigned) = if let Some(rest) = raw.strip_prefix('-') {
        (true, rest)
    } else if let Some(rest) = raw.strip_prefix('+') {
        (false, rest)
    } else {
        (false, raw)
    };

    let (mantissa, exp, has_exponent) = match unsigned.split_once(['e', 'E']) {
        Some((m, e_str)) => {
            let (exp_neg, exp_digits) = if let Some(r) = e_str.strip_prefix('-') {
                (true, r)
            } else if let Some(r) = e_str.strip_prefix('+') {
                (false, r)
            } else {
                (false, e_str)
            };
            if exp_digits.is_empty() || !exp_digits.bytes().all(|b| b.is_ascii_digit()) {
                return None;
            }
            let abs_exp = exp_digits.parse::<i32>().ok()?;
            let signed_exp = if exp_neg { -abs_exp } else { abs_exp };
            // Reject extreme/underflowing exponents such as `1e-400`.
            if !(-308..=308).contains(&signed_exp) {
                return None;
            }
            (m, signed_exp, true)
        }
        None => (unsigned, 0_i32, false),
    };

    let (int_digits, frac_digits) = match mantissa.split_once('.') {
        Some((int_part, frac_part)) => {
            if int_part.is_empty() || frac_part.is_empty() {
                return None;
            }
            (int_part, frac_part)
        }
        None => {
            if mantissa.is_empty() {
                return None;
            }
            (mantissa, "")
        }
    };

    if !int_digits.bytes().all(|b| b.is_ascii_digit())
        || !frac_digits.bytes().all(|b| b.is_ascii_digit())
    {
        return None;
    }

    let split_pos = (int_digits.len() as i64) + (exp as i64);
    let total_digits = int_digits.len() + frac_digits.len();
    let digit_at = |idx: usize| -> u8 {
        if idx < int_digits.len() {
            int_digits.as_bytes()[idx] - b'0'
        } else {
            frac_digits.as_bytes()[idx - int_digits.len()] - b'0'
        }
    };

    let int_len = if split_pos <= 0 {
        if (0..total_digits).any(|idx| digit_at(idx) != 0) {
            return None;
        }
        0usize
    } else {
        let split = split_pos as usize;
        if split < total_digits && (split..total_digits).any(|idx| digit_at(idx) != 0) {
            return None;
        }
        split
    };

    // Accumulate as negative i64 so i64::MIN (-9223372036854775808) is handled without overflow.
    let mut acc: i64 = 0;
    let present_int = int_len.min(total_digits);
    for idx in 0..present_int {
        acc = acc.checked_mul(10)?.checked_sub(digit_at(idx) as i64)?;
    }
    if int_len > present_int && acc != 0 {
        for _ in present_int..int_len {
            acc = acc.checked_mul(10)?;
        }
    }

    let val = if neg { acc } else { acc.checked_neg()? };
    // Scientific notation is only trusted strictly within (-2^53, 2^53), where f64 integers
    // are uniquely representable (rejecting imprecise float exports like `1e17` or `9007199254740993.0e0`).
    const MAX_EXACT_F64_ABS: u64 = 1_u64 << 53;
    if has_exponent && val.unsigned_abs() >= MAX_EXACT_F64_ABS {
        return None;
    }
    Some(val)
}

fn compute_finite_stats(values: &[f64]) -> (Option<f64>, Option<f64>, usize) {
    let mut min_v = f64::INFINITY;
    let mut max_v = f64::NEG_INFINITY;
    let mut count = 0usize;
    for &v in values {
        if v.is_finite() {
            if v < min_v {
                min_v = v;
            }
            if v > max_v {
                max_v = v;
            }
            count += 1;
        }
    }
    if count == 0 {
        (None, None, 0)
    } else {
        (Some(min_v), Some(max_v), count)
    }
}

fn compute_pearson_and_fit(points: &[ScatterPoint]) -> (Option<f64>, Option<f64>, Option<f64>) {
    let n = points.len();
    if n < 3 {
        return (None, None, None);
    }
    let inv_n = 1.0 / (n as f64);
    let mut sum_x = 0.0;
    let mut sum_y = 0.0;
    let mut min_x = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    for p in points {
        if !p.x.is_finite() || !p.y.is_finite() {
            return (None, None, None);
        }
        sum_x += p.x;
        sum_y += p.y;
        if p.x < min_x {
            min_x = p.x;
        }
        if p.x > max_x {
            max_x = p.x;
        }
        if p.y < min_y {
            min_y = p.y;
        }
        if p.y > max_y {
            max_y = p.y;
        }
    }
    let span_x = max_x - min_x;
    let span_y = max_y - min_y;
    if !span_x.is_finite() || !span_y.is_finite() {
        return (None, None, None);
    }
    // Preserve bit-identical sum*inv_n means on normal inputs; fall back to Welford only if
    // the raw sum overflows (e.g. constant/clustered values near f64::MAX).
    let mean_x = if sum_x.is_finite() {
        sum_x * inv_n
    } else {
        let mut m = 0.0_f64;
        for (k, p) in points.iter().enumerate() {
            m += (p.x - m) / ((k + 1) as f64);
        }
        m
    };
    let mean_y = if sum_y.is_finite() {
        sum_y * inv_n
    } else {
        let mut m = 0.0_f64;
        for (k, p) in points.iter().enumerate() {
            m += (p.y - m) / ((k + 1) as f64);
        }
        m
    };
    if !mean_x.is_finite() || !mean_y.is_finite() {
        return (None, None, None);
    }
    let x_varies =
        span_x > 0.0 && span_x > 16.0 * f64::EPSILON * min_x.abs().max(max_x.abs());
    let y_varies =
        span_y > 0.0 && span_y > 16.0 * f64::EPSILON * min_y.abs().max(max_y.abs());

    if !x_varies {
        return (None, None, None);
    }

    let mut scale_x = 0.0_f64;
    let mut scale_y = 0.0_f64;
    for p in points {
        let ax = (p.x - mean_x).abs();
        let ay = (p.y - mean_y).abs();
        if ax > scale_x {
            scale_x = ax;
        }
        if ay > scale_y {
            scale_y = ay;
        }
    }
    if !scale_x.is_finite() || scale_x <= 0.0 {
        return (None, None, None);
    }

    let mut sxx_u = 0.0;
    let mut syy_u = 0.0;
    let mut sxy_u = 0.0;
    let use_y_scale = y_varies && scale_y.is_finite() && scale_y > 0.0;
    for p in points {
        let ux = (p.x - mean_x) / scale_x;
        sxx_u += ux * ux;
        if use_y_scale {
            let uy = (p.y - mean_y) / scale_y;
            syy_u += uy * uy;
            sxy_u += ux * uy;
        }
    }

    if sxx_u <= 0.0 || !sxx_u.is_finite() {
        return (None, None, None);
    }
    if !use_y_scale {
        return (None, Some(0.0), Some(mean_y));
    }

    let denom_u = (sxx_u * syy_u).sqrt();
    let r = if denom_u > 0.0 && denom_u.is_finite() {
        Some((sxy_u / denom_u).clamp(-1.0, 1.0))
    } else {
        None
    };
    let m = (sxy_u / sxx_u) * (scale_y / scale_x);
    let b = mean_y - m * mean_x;
    let (slope, intercept) = if m.is_finite() && b.is_finite() {
        (Some(m), Some(b))
    } else {
        (None, None)
    };
    (r, slope, intercept)
}

fn fill_ranks_with_ties(pairs: &mut [(f64, usize)], ranks: &mut [f64]) {
    let n = pairs.len();
    pairs.sort_unstable_by(|a, b| a.0.total_cmp(&b.0));
    let mut i = 0;
    while i < n {
        let v0 = pairs[i].0;
        let mut j = i + 1;
        while j < n {
            let vj = pairs[j].0;
            let tol = 1e-12 * v0.abs().max(vj.abs());
            if (vj - v0).abs() <= tol {
                j += 1;
            } else {
                break;
            }
        }
        let avg_rank = 0.5 * ((i + 1) as f64 + j as f64);
        for &(_, idx) in &pairs[i..j] {
            ranks[idx] = avg_rank;
        }
        i = j;
    }
}

fn compute_spearman_rho(points: &[ScatterPoint]) -> Option<f64> {
    let n = points.len();
    if n < 3 || points.iter().any(|p| !p.x.is_finite() || !p.y.is_finite()) {
        return None;
    }
    let mut pairs: Vec<(f64, usize)> = points
        .iter()
        .enumerate()
        .map(|(i, p)| (p.x, i))
        .collect();
    let mut rx = vec![0.0_f64; n];
    fill_ranks_with_ties(&mut pairs, &mut rx);

    for (slot, (i, p)) in pairs.iter_mut().zip(points.iter().enumerate()) {
        *slot = (p.y, i);
    }
    let mut ry = vec![0.0_f64; n];
    fill_ranks_with_ties(&mut pairs, &mut ry);

    // Exact analytical mean of average ranks over 1..=n is (n + 1) / 2
    let mean_r = 0.5 * (n + 1) as f64;
    let mut num = 0.0;
    let mut dx2 = 0.0;
    let mut dy2 = 0.0;
    for i in 0..n {
        let dx = rx[i] - mean_r;
        let dy = ry[i] - mean_r;
        num += dx * dy;
        dx2 += dx * dx;
        dy2 += dy * dy;
    }
    let denom = (dx2 * dy2).sqrt();
    if dx2 > 0.0 && dy2 > 0.0 && denom > 0.0 && denom.is_finite() {
        Some((num / denom).clamp(-1.0, 1.0))
    } else {
        None
    }
}

fn quantile_sorted(sorted: &[f64], q: f64) -> f64 {
    let n = sorted.len();
    if n == 0 {
        return f64::NAN;
    }
    if n == 1 {
        return sorted[0];
    }
    let pos = q.clamp(0.0, 1.0) * (n - 1) as f64;
    let lo = pos.floor() as usize;
    let hi = pos.ceil() as usize;
    let frac = pos - lo as f64;
    sorted[lo] * (1.0 - frac) + sorted[hi] * frac
}

fn compute_binned_medians(points: &[ScatterPoint], num_bins: usize) -> Vec<BinnedMedianPoint> {
    if points.len() < 6
        || num_bins == 0
        || points.iter().any(|p| !p.x.is_finite() || !p.y.is_finite())
    {
        return Vec::new();
    }
    let mut min_x = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    for p in points {
        if p.x < min_x {
            min_x = p.x;
        }
        if p.x > max_x {
            max_x = p.x;
        }
    }
    let span = max_x - min_x;
    let scale = min_x.abs().max(max_x.abs());
    if !span.is_finite() || span <= 0.0 || span <= f64::EPSILON * scale {
        return Vec::new();
    }

    let mut bins: Vec<(Vec<f64>, Vec<f64>)> = (0..num_bins)
        .map(|_| (Vec::new(), Vec::new()))
        .collect();
    let num_bins_f = num_bins as f64;
    let max_bin = num_bins - 1;
    for p in points {
        let frac = ((p.x - min_x) / span).clamp(0.0, 1.0);
        let b = ((frac * num_bins_f).floor() as usize).min(max_bin);
        bins[b].0.push(p.x);
        bins[b].1.push(p.y);
    }

    let mut out = Vec::with_capacity(num_bins);
    for (mut xs, mut ys) in bins {
        if ys.len() < 3 {
            continue;
        }
        xs.sort_unstable_by(|a, b| a.total_cmp(b));
        ys.sort_unstable_by(|a, b| a.total_cmp(b));
        out.push(BinnedMedianPoint {
            x_center: quantile_sorted(&xs, 0.5),
            y_median: quantile_sorted(&ys, 0.5),
            y_p16: quantile_sorted(&ys, 0.16),
            y_p84: quantile_sorted(&ys, 0.84),
            count: ys.len(),
        });
    }
    out
}

/// Deterministic stratified subsampling preserving X-axis distribution and extreme outliers.
fn deterministic_stratified_subsample(
    points: &[ScatterPoint],
    max_points: usize,
) -> Vec<ScatterPoint> {
    let n = points.len();
    if n <= max_points {
        return points.to_vec();
    }
    let mut indexed: Vec<(f64, usize)> = points
        .iter()
        .enumerate()
        .map(|(i, p)| (p.x, i))
        .collect();
    indexed.sort_by(|a, b| {
        a.0.total_cmp(&b.0)
            .then_with(|| points[a.1].id.cmp(&points[b.1].id))
            .then_with(|| a.1.cmp(&b.1))
    });

    let step = n as f64 / max_points as f64;
    let mut out = Vec::with_capacity(max_points);
    for k in 0..max_points {
        let pos = ((k as f64 + 0.5) * step).floor() as usize;
        let idx = indexed[pos.min(n - 1)].1;
        out.push(points[idx].clone());
    }
    out
}

/// Real TNG50-1 Snap 99 subhalo anchors matched to HaloSight's 945-Object Atlas
/// `(SubfindID, M_star [1e10 Msun], M_200c [1e12 Msun], SFR [Msun/yr])`.
#[allow(clippy::approx_constant)]
const TNG50_ATLAS_SEEDS: &[(i64, f64, f64, f64)] = &[
    (488530, 11.14, 1.59, 7.08),
    (342447, 9.46, 7.01, 15.40),
    (358609, 9.70, 5.04, 0.312),
    (372754, 18.96, 4.61, 1.67),
    (372755, 6.93, 4.61, 11.90),
    (388544, 18.43, 4.59, 8.10),
    (392277, 5.15, 3.96, 0.93),
    (400973, 16.82, 3.77, 0.271),
    (400974, 3.89, 3.77, 1.59),
    (402555, 13.57, 2.64, 1.73),
    (411449, 16.61, 3.87, 1.81),
    (414917, 15.27, 2.83, 0.434),
    (414918, 3.22, 2.83, 0.129),
    (416713, 13.73, 3.68, 1.39),
    (419618, 6.41, 3.17, 0.367),
    (421555, 13.02, 3.57, 2.05),
    (422754, 9.22, 3.05, 1.39),
    (424288, 10.63, 3.07, 2.43),
    (425719, 12.42, 3.33, 7.89),
    (427211, 14.51, 3.08, 13.60),
    (428177, 10.43, 2.20, 0.04),
    (429471, 12.82, 3.03, 0.05),
    (430864, 12.17, 2.09, 2.58),
    (432106, 15.39, 2.61, 9.67),
    (433289, 18.91, 3.14, 3.07),
    (435752, 12.20, 2.64, 4.84),
    (436932, 14.41, 2.74, 1.77),
    (438148, 19.02, 2.99, 6.12),
    (439099, 13.21, 3.26, 0.621),
    (440407, 9.14, 1.83, 1.26),
    (441709, 13.99, 2.54, 20.00),
    (443049, 8.02, 2.48, 0.149),
    (445626, 13.91, 2.54, 3.85),
    (446665, 5.59, 1.73, 0.71),
    (447914, 14.52, 3.40, 0.06),
];

use crate::math_util::SplitMix64;

/// Build the built-in 500-subhalo **Demo TNG50-1 Snap 99 Supplementary Catalog Bundle**
/// containing 5 physically correlated TNG tables (`fof_subhalo_tab_099`, `stellar_circs`,
/// `hih2_galaxy`, `stellar_assembly`, `disperse`) anchored on our Atlas TNG50-1 SubfindIDs!
pub fn build_demo_tng50_bundle() -> Vec<CatalogTable> {
    let mut tables = demo_tng50_tables();
    for t in &mut tables {
        t.name = format!("{DEMO_TABLE_PREFIX}{}", t.name);
    }
    tables
}

/// Start of the names of the made-up tables of [`build_demo_tng50_bundle`].
const DEMO_TABLE_PREFIX: &str = "demo-";

fn demo_tng50_tables() -> Vec<CatalogTable> {
    const N: usize = 500;
    let mut rng = SplitMix64::new(0x544E_4735_3039_3901);

    let mut subfind_ids = Vec::with_capacity(N);
    let mut m_star = Vec::with_capacity(N);
    let mut m_200c = Vec::with_capacity(N);
    let mut sfr = Vec::with_capacity(N);
    let mut z_gas = Vec::with_capacity(N);
    let mut m_bh = Vec::with_capacity(N);
    let mut r_half = Vec::with_capacity(N);

    // stellar_circs
    let mut circ_07 = Vec::with_capacity(N);
    let mut circ_net = Vec::with_capacity(N);
    let mut circ_bulge = Vec::with_capacity(N);
    let mut j_star = Vec::with_capacity(N);
    let mut axis_ba = Vec::with_capacity(N);
    let mut axis_ca = Vec::with_capacity(N);
    let mut triax = Vec::with_capacity(N);

    // hih2_galaxy
    let mut m_hi = Vec::with_capacity(N);
    let mut m_h2_gk11 = Vec::with_capacity(N);
    let mut m_h2_k13 = Vec::with_capacity(N);
    let mut m_neutral = Vec::with_capacity(N);
    let mut f_h2 = Vec::with_capacity(N);
    let mut log_mh2_mhi = Vec::with_capacity(N);
    let mut r_hi = Vec::with_capacity(N);
    let mut r_h2 = Vec::with_capacity(N);

    // stellar_assembly
    let mut m_insitu = Vec::with_capacity(N);
    let mut m_exsitu = Vec::with_capacity(N);
    let mut f_exsitu = Vec::with_capacity(N);
    let mut n_mergers = Vec::with_capacity(N);
    let mut n_major = Vec::with_capacity(N);

    // disperse
    let mut d_skel = Vec::with_capacity(N);
    let mut d_node = Vec::with_capacity(N);
    let mut d_sad1 = Vec::with_capacity(N);
    let mut d_minima = Vec::with_capacity(N);

    let used_seeds: HashSet<i64> = TNG50_ATLAS_SEEDS.iter().map(|s| s.0).collect();
    let mut next_synth_id = 450_100i64;

    const LN_10: f64 = std::f64::consts::LN_10;
    const INV_1P8: f64 = 1.0 / 1.8;
    #[inline]
    fn exp10_fast(x: f64) -> f64 {
        (x * LN_10).exp()
    }

    for i in 0..N {
        let (sid, ms, mh, sf, log_ms, log_ssfr) = if let Some(&(id, ms10, mh12, sf_val)) = TNG50_ATLAS_SEEDS.get(i) {
            let ms_v = ms10 * 1e10;
            let sf_v = sf_val.max(0.015);
            (id, ms_v, mh12 * 1e12, sf_v, ms_v.log10(), (sf_v / ms_v).log10())
        } else {
            while used_seeds.contains(&next_synth_id) {
                next_synth_id += 1;
            }
            let id = next_synth_id;
            next_synth_id += 17 + (rng.next_u64() % 43) as i64;

            // Sample realistic TNG50-1 stellar mass log10(M*/Msun) in [9.3, 11.75]
            let log_ms = 9.3 + 2.45 * rng.next_f64().powf(0.85);
            let ms_val = exp10_fast(log_ms);
            // Approximate Moster+13 inverse SHMR with scatter
            let log_mh = if log_ms < 10.6 {
                11.1 + (log_ms - 9.3) * 0.65 + 0.16 * rng.next_normal()
            } else {
                11.95 + (log_ms - 10.6) * 1.45 + 0.22 * rng.next_normal()
            };
            let mh_val = exp10_fast(log_mh.clamp(10.8, 14.3));
            // Bimodal SFMS + quiescent population above log M* ~ 10.6
            let quench_prob = (1.0 / (1.0 + (-2.8 * (log_ms - 10.75)).exp())).clamp(0.04, 0.85);
            let is_quenched = rng.next_f64() < quench_prob;
            let log_sfr = if is_quenched {
                -1.8 + 0.35 * (log_ms - 10.5) + 0.35 * rng.next_normal()
            } else {
                0.22 + 0.78 * (log_ms - 10.3) + 0.24 * rng.next_normal()
            };
            let log_sfr_clamped = log_sfr.clamp(-2.8, 2.2);
            (
                id,
                ms_val,
                mh_val,
                exp10_fast(log_sfr_clamped),
                log_ms,
                log_sfr_clamped - log_ms,
            )
        };

        let sf_activity = ((log_ssfr + 11.4) * INV_1P8).clamp(0.0, 1.25);

        // Ex-situ fraction increases strongly with stellar mass (Rodriguez-Gomez+16)
        let f_ex_mean = (0.04 + 0.72 / (1.0 + (-2.4 * (log_ms - 10.95)).exp())).clamp(0.02, 0.88);
        let f_ex = (f_ex_mean + 0.085 * rng.next_normal()).clamp(0.01, 0.92);

        // Disk circularity correlates strongly with SF activity and anti-correlates with ex-situ fraction
        let f_disk = (0.14 + 0.56 * sf_activity - 0.52 * f_ex + 0.075 * rng.next_normal())
            .clamp(0.03, 0.88);
        let f_net = (f_disk - (0.03 + 0.14 * (1.0 - f_disk) * rng.next_f64())).clamp(-0.05, f_disk);
        let f_blg = (1.0 - f_disk + 0.05 * rng.next_normal()).clamp(0.08, 0.96);
        let j_val = exp10_fast(
            (2.45 + 0.58 * (log_ms - 10.3) + 0.45 * (f_disk - 0.4) + 0.12 * rng.next_normal())
                .clamp(1.2, 4.1),
        );
        let ca = (0.24 + 0.56 * (1.0 - f_disk) + 0.06 * rng.next_normal()).clamp(0.16, 0.95);
        let ba = (ca + (1.0 - ca) * (0.45 + 0.48 * rng.next_f64())).clamp(ca + 0.01, 0.99);
        let t_triax = ((1.0 - ba * ba) / (1.0 - ca * ca).max(1e-4)).clamp(0.0, 1.0);

        // HI / H2 gas properties (Diemer+18/19): disk-dominated SF galaxies have higher M_H2/M_HI & gas fraction
        let log_mhi = (9.35 + 0.34 * (log_ms - 10.3) + 0.65 * sf_activity + 0.24 * rng.next_normal())
            .clamp(7.4, 10.9);
        let hi_val = exp10_fast(log_mhi);
        let log_r_mol = (-0.68 + 1.25 * f_disk + 0.14 * sf_activity + 0.15 * rng.next_normal())
            .clamp(-1.8, 0.75);
        let h2_gk = hi_val * exp10_fast(log_r_mol);
        let h2_k13 = h2_gk * exp10_fast(-0.04 + 0.07 * rng.next_normal());
        let neut = hi_val + h2_gk;
        let fh2_val = h2_gk / neut;
        let r_hi_val = exp10_fast(0.51 * log_mhi - 3.35 + 0.08 * rng.next_normal()).clamp(2.5, 95.0);
        let r_h2_val = (r_hi_val * (0.28 + 0.14 * rng.next_f64())).clamp(0.8, 28.0);

        // Mergers & in-situ/ex-situ masses
        let nm_tot = ((2.0 + 18.0 * f_ex + 3.0 * rng.next_f64()).round()).clamp(0.0, 35.0);
        let nm_maj = ((0.2 + 4.8 * f_ex + 0.9 * rng.next_normal()).round())
            .clamp(0.0, 9.0)
            .min(nm_tot);

        // Cosmic web distances (DisPerSE): massive / quenched galaxies live closer to nodes & filaments
        let log_d_skel = (0.15 - 0.52 * f_ex - 0.18 * (log_ms - 10.3) + 0.32 * rng.next_normal())
            .clamp(-1.5, 1.2);
        let d_skel_val = exp10_fast(log_d_skel);
        let d_node_val = (d_skel_val * (1.8 + 2.4 * rng.next_f64())).clamp(0.05, 18.0);
        let d_sad1_val = (d_skel_val * (1.2 + 1.5 * rng.next_f64())).clamp(0.04, 14.0);
        let d_min_val = (3.5 + 4.2 * rng.next_f64() - 1.1 * f_ex).clamp(0.4, 15.0);

        // Group catalog auxiliary
        let z_val = (0.65 + 0.38 * (log_ms - 10.2) + 0.14 * rng.next_normal()).clamp(0.12, 2.8);
        let bh_val = exp10_fast((7.9 + 1.15 * (log_ms - 10.5) + 0.32 * rng.next_normal()).clamp(5.8, 9.9));
        let rh_val = exp10_fast((0.68 + 0.32 * (log_ms - 10.3) + 0.12 * rng.next_normal()).clamp(0.15, 1.65));

        subfind_ids.push(sid);
        m_star.push(ms);
        m_200c.push(mh);
        sfr.push(sf);
        z_gas.push(z_val);
        m_bh.push(bh_val);
        r_half.push(rh_val);

        circ_07.push(f_disk);
        circ_net.push(f_net);
        circ_bulge.push(f_blg);
        j_star.push(j_val);
        axis_ba.push(ba);
        axis_ca.push(ca);
        triax.push(t_triax);

        m_hi.push(hi_val);
        m_h2_gk11.push(h2_gk);
        m_h2_k13.push(h2_k13);
        m_neutral.push(neut);
        f_h2.push(fh2_val);
        log_mh2_mhi.push(log_r_mol);
        r_hi.push(r_hi_val);
        r_h2.push(r_h2_val);

        m_insitu.push(ms * (1.0 - f_ex));
        m_exsitu.push(ms * f_ex);
        f_exsitu.push(f_ex);
        n_mergers.push(nm_tot);
        n_major.push(nm_maj);

        d_skel.push(d_skel_val);
        d_node.push(d_node_val);
        d_sad1.push(d_sad1_val);
        d_minima.push(d_min_val);
    }

    let grp_table = CatalogTable {
        id: "demo:tng50_fof_subhalo_tab_099".into(),
        name: "fof_subhalo_tab_099 (TNG50-1)".into(),
        path: "demo://tng50-1/fof_subhalo_tab_099.hdf5".into(),
        family: CatalogFamily::TngGroupCatalog,
        snapshot_num: Some(99),
        id_column: "SubfindID".into(),
        row_ids: subfind_ids.clone(),
        row_count: N,
        columns: vec![
            CatalogColumn::from_f64("SubhaloMassStellar", CatalogFamily::TngGroupCatalog, m_star, None, None),
            CatalogColumn::from_f64("SubhaloMassHalo200c", CatalogFamily::TngGroupCatalog, m_200c, None, None),
            CatalogColumn::from_f64("SubhaloSFR", CatalogFamily::TngGroupCatalog, sfr, None, None),
            CatalogColumn::from_f64("SubhaloGasMetallicity", CatalogFamily::TngGroupCatalog, z_gas, None, None),
            CatalogColumn::from_f64("SubhaloBHMass", CatalogFamily::TngGroupCatalog, m_bh, None, None),
            CatalogColumn::from_f64("SubhaloHalfmassRadStars", CatalogFamily::TngGroupCatalog, r_half, None, None),
        ],
    };

    let circs_table = CatalogTable {
        id: "demo:tng50_stellar_circs_099".into(),
        name: "stellar_circs.hdf5 (Snap 99)".into(),
        path: "demo://tng50-1/stellar_circs.hdf5".into(),
        family: CatalogFamily::TngStellarCircs,
        snapshot_num: Some(99),
        id_column: "SubfindID".into(),
        row_ids: subfind_ids.clone(),
        row_count: N,
        columns: vec![
            CatalogColumn::from_f64("CircAbove07Frac", CatalogFamily::TngStellarCircs, circ_07, None, None),
            CatalogColumn::from_f64("CircAbove07MinusBelowNeg07Frac", CatalogFamily::TngStellarCircs, circ_net, None, None),
            CatalogColumn::from_f64("CircTwiceBelow0Frac", CatalogFamily::TngStellarCircs, circ_bulge, None, None),
            CatalogColumn::from_f64("SpecificAngMom", CatalogFamily::TngStellarCircs, j_star, None, None),
            CatalogColumn::from_f64("AxisRatio_b_a", CatalogFamily::TngStellarCircs, axis_ba, None, None),
            CatalogColumn::from_f64("AxisRatio_c_a", CatalogFamily::TngStellarCircs, axis_ca, None, None),
            CatalogColumn::from_f64("Triaxiality", CatalogFamily::TngStellarCircs, triax, None, None),
        ],
    };

    let hih2_table = CatalogTable {
        id: "demo:tng50_hih2_galaxy_099".into(),
        name: "hih2_galaxy_099.hdf5".into(),
        path: "demo://tng50-1/hih2_galaxy_099.hdf5".into(),
        family: CatalogFamily::TngHiH2,
        snapshot_num: Some(99),
        id_column: "id_subhalo".into(),
        row_ids: subfind_ids.clone(),
        row_count: N,
        columns: vec![
            CatalogColumn::from_f64("m_hi", CatalogFamily::TngHiH2, m_hi, None, None),
            CatalogColumn::from_f64("m_h2_GK11", CatalogFamily::TngHiH2, m_h2_gk11, None, None),
            CatalogColumn::from_f64("m_h2_K13", CatalogFamily::TngHiH2, m_h2_k13, None, None),
            CatalogColumn::from_f64("m_neutral_H", CatalogFamily::TngHiH2, m_neutral, None, None),
            CatalogColumn::from_f64("f_h2", CatalogFamily::TngHiH2, f_h2, None, None),
            CatalogColumn::from_f64("log_mh2_mhi", CatalogFamily::TngHiH2, log_mh2_mhi, None, None),
            CatalogColumn::from_f64("r_hi", CatalogFamily::TngHiH2, r_hi, None, None),
            CatalogColumn::from_f64("r_h2", CatalogFamily::TngHiH2, r_h2, None, None),
        ],
    };

    let assembly_table = CatalogTable {
        id: "demo:tng50_stellar_assembly_099".into(),
        name: "stellar_assembly.hdf5 (Snap 99)".into(),
        path: "demo://tng50-1/stellar_assembly.hdf5".into(),
        family: CatalogFamily::TngStellarAssembly,
        snapshot_num: Some(99),
        id_column: "SubfindID".into(),
        row_ids: subfind_ids.clone(),
        row_count: N,
        columns: vec![
            CatalogColumn::from_f64("StellarMassInSitu", CatalogFamily::TngStellarAssembly, m_insitu, None, None),
            CatalogColumn::from_f64("StellarMassExSitu", CatalogFamily::TngStellarAssembly, m_exsitu, None, None),
            CatalogColumn::from_f64("ExSituFrac", CatalogFamily::TngStellarAssembly, f_exsitu, None, None),
            CatalogColumn::from_f64("NumMergersTotal", CatalogFamily::TngStellarAssembly, n_mergers, None, None),
            CatalogColumn::from_f64("NumMajorMergersTotal", CatalogFamily::TngStellarAssembly, n_major, None, None),
        ],
    };

    let disperse_table = CatalogTable {
        id: "demo:tng50_disperse_099".into(),
        name: "disperse_099.hdf5".into(),
        path: "demo://tng50-1/disperse_099.hdf5".into(),
        family: CatalogFamily::TngDisperse,
        snapshot_num: Some(99),
        id_column: "subhalo_ID".into(),
        row_ids: subfind_ids,
        row_count: N,
        columns: vec![
            CatalogColumn::from_f64("d_skel", CatalogFamily::TngDisperse, d_skel, None, None),
            CatalogColumn::from_f64("d_node", CatalogFamily::TngDisperse, d_node, None, None),
            CatalogColumn::from_f64("d_saddle_1", CatalogFamily::TngDisperse, d_sad1, None, None),
            CatalogColumn::from_f64("d_minima", CatalogFamily::TngDisperse, d_minima, None, None),
        ],
    };

    vec![grp_table, circs_table, hih2_table, assembly_table, disperse_table]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn family_auto_detection_covers_all_tng_and_multisim_patterns() {
        let cases: &[(&str, &[&str], CatalogFamily)] = &[
            ("fof_subhalo_tab_099.0.hdf5", &["Subhalo/SubhaloMassType", "Group/Group_M_Crit200"], CatalogFamily::TngGroupCatalog),
            ("stellar_circs.hdf5", &["Snapshot_99/CircAbove07Frac", "Snapshot_99/SpecificAngMom"], CatalogFamily::TngStellarCircs),
            ("hih2_galaxy_099.hdf5", &["id_subhalo", "m_hi", "m_h2_GK11"], CatalogFamily::TngHiH2),
            ("stellar_assembly.hdf5", &["Snapshot_99/StellarMassExSitu", "Snapshot_99/NumMajorMergersTotal"], CatalogFamily::TngStellarAssembly),
            ("sfr_catalog_099.hdf5", &["Snapshot_99/SFR_MsunPerYrs_in_rad_5pkpc_100Myrs"], CatalogFamily::TngSfrCatalog),
            ("morphs_kinematic.hdf5", &["f_cold_disk", "kappa_rot"], CatalogFamily::TngMorphsKinematic),
            ("morphs_deeplearn.hdf5", &["P_late", "T_type"], CatalogFamily::TngMorphsDeepLearn),
            ("sdss_photometry_099.hdf5", &["Subhalo_StellarPhot_p07c_cf00dust_res_conv_ns1_rad30pkpc"], CatalogFamily::TngSdssPhotometry),
            ("skirt_morphs_099.hdf5", &["gini", "m20", "sersic_n"], CatalogFamily::TngSkirtMorphs),
            ("disperse_099.hdf5", &["d_skel", "d_node", "d_saddle_1"], CatalogFamily::TngDisperse),
            ("halo_structure_099.hdf5", &["c200c", "spin_Bullock"], CatalogFamily::TngHaloStructure),
            ("aperture_masses_099.hdf5", &["M_star_30kpc", "M_tot_30kpc"], CatalogFamily::TngApertureMasses),
            ("tng_cluster_coolcore.hdf5", &["K0_keV_cm2", "t_cool_0_Gyr", "c_SB"], CatalogFamily::TngClusterCoolCore),
            ("tng_cluster_relaxedness.hdf5", &["f_sub", "offset_com"], CatalogFamily::TngClusterRelaxedness),
            ("blackhole_mergers.hdf5", &["id_out", "id_in", "mass_out"], CatalogFamily::TngBlackholeSummary),
            ("m100n1024_151.hdf5", &["galaxy_data/sfr", "halo_data/GroupID"], CatalogFamily::CaesarSimba),
            ("simba100_all_galaxies_z0.csv", &["caesar_galaxy_index", "Mstar_Msun"], CatalogFamily::CaesarSimba),
            ("catalog_sfh_interval_mean_sfr.csv", &["interval", "formed_mass_Msun", "mean_SFR_Msun_per_yr"], CatalogFamily::Fire2Catalog),
            ("eagle_RefL0100N1504_subfind.hdf5", &["GroupNumber", "SubGroupNumber"], CatalogFamily::EagleSubfind),
            ("custom_user_table.csv", &["alpha", "beta"], CatalogFamily::GenericTabular),
        ];

        for &(fname, cols, expected) in cases {
            let owned: Vec<String> = cols.iter().map(|s| (*s).to_string()).collect();
            let got = detect_catalog_family(fname, &owned);
            assert_eq!(got, expected, "Failed detection for {fname} ({cols:?})");
        }
    }

    #[test]
    fn csv_parser_handles_quoted_multiline_and_auto_ids() {
        let csv = concat!(
            "caesar_galaxy_index,central,Mstar_Msun,notes,SFR_Msun_yr\n",
            "10,True,1.25e11,\"array([1, 2,\n 3, 4])\",4.2\n",
            "25,False,3.80e10,\"plain, quoted\",0.15\n",
            "42,True,5.50e11,\"\",0.0\n"
        );
        let tbl = parse_csv_catalog_str("simba_test.csv", "/tmp/simba_test.csv", csv, ',').unwrap();
        assert_eq!(tbl.family, CatalogFamily::CaesarSimba);
        assert_eq!(tbl.id_column, "caesar_galaxy_index");
        assert_eq!(tbl.row_ids, vec![10, 25, 42]);
        assert_eq!(tbl.row_count, 3);
        let mstar = tbl.columns.iter().find(|c| c.meta.key == "Mstar_Msun").unwrap();
        assert!((mstar.values[0] - 1.25e11).abs() < 1.0);
        assert!((mstar.values[1] - 3.80e10).abs() < 1.0);
    }

    #[test]
    fn left_and_inner_joins_disambiguate_and_lookup_dossier() {
        let t1 = CatalogTable {
            id: "t1".into(),
            name: "circs".into(),
            path: "/a".into(),
            family: CatalogFamily::TngStellarCircs,
            snapshot_num: Some(99),
            id_column: "SubfindID".into(),
            row_ids: vec![100, 200, 300],
            row_count: 3,
            columns: vec![
                CatalogColumn::from_f64("CircAbove07Frac", CatalogFamily::TngStellarCircs, vec![0.7, 0.2, 0.5], None, None),
                CatalogColumn::from_f64("Mass", CatalogFamily::TngStellarCircs, vec![10.1, 11.2, 10.5], None, None),
            ],
        };
        let t2 = CatalogTable {
            id: "t2".into(),
            name: "hih2".into(),
            path: "/b".into(),
            family: CatalogFamily::TngHiH2,
            snapshot_num: Some(99),
            id_column: "id_subhalo".into(),
            row_ids: vec![300, 100, 999],
            row_count: 3,
            columns: vec![
                CatalogColumn::from_f64("m_hi", CatalogFamily::TngHiH2, vec![1e9, 5e9, 2e9], None, None),
                CatalogColumn::from_f64("Mass", CatalogFamily::TngHiH2, vec![1e10, 2e10, 3e10], None, None),
            ],
        };

        let left = JoinedCatalogStore::join_tables(vec![t1.clone(), t2.clone()], JoinMode::Left).unwrap();
        assert_eq!(left.row_ids, vec![100, 200, 300]);
        assert!(left.col_index.contains_key("circs.Mass"));
        assert!(left.col_index.contains_key("hih2.Mass"));
        let hi_col = &left.columns[left.col_index["m_hi"]];
        assert!((hi_col.values[0] - 5e9).abs() < 1.0);
        assert!(hi_col.values[1].is_nan());
        assert!((hi_col.values[2] - 1e9).abs() < 1.0);

        let dossier = left.get_subhalo_dossier(100).unwrap();
        assert_eq!(dossier.subhalo_id, 100);
        assert_eq!(dossier.groups.len(), 2);

        let inner = JoinedCatalogStore::join_tables(vec![t1, t2], JoinMode::Inner).unwrap();
        assert_eq!(inner.row_ids, vec![100, 300]);
    }

    #[test]
    fn benchmark_50k_three_catalog_join_under_300ms() {
        const N: usize = 50_000;
        let ids1: Vec<i64> = (0..N as i64).collect();
        let ids2: Vec<i64> = (0..N as i64).rev().collect();
        let ids3: Vec<i64> = (0..N as i64).map(|i| (i * 7919) % N as i64).collect();

        let make_tbl = |idx: usize, fam: CatalogFamily, ids: Vec<i64>, col_a: &str, col_b: &str| CatalogTable {
            id: format!("bench_{idx}"),
            name: format!("bench_{idx}"),
            path: format!("/bench_{idx}.hdf5"),
            family: fam,
            snapshot_num: Some(99),
            id_column: "SubfindID".into(),
            row_ids: ids,
            row_count: N,
            columns: vec![
                CatalogColumn::from_f64(col_a, fam, (0..N).map(|i| (i as f64) * 1e-4).collect(), None, None),
                CatalogColumn::from_f64(col_b, fam, (0..N).map(|i| ((i % 97) as f64) * 0.01).collect(), None, None),
            ],
        };

        let t1 = make_tbl(1, CatalogFamily::TngStellarCircs, ids1, "CircAbove07Frac", "SpecificAngMom");
        let t2 = make_tbl(2, CatalogFamily::TngHiH2, ids2, "m_hi", "m_h2_GK11");
        let t3 = make_tbl(3, CatalogFamily::TngStellarAssembly, ids3, "ExSituFrac", "NumMergersTotal");

        let t0 = Instant::now();
        let store = JoinedCatalogStore::join_tables(vec![t1, t2, t3], JoinMode::Left).unwrap();
        let elapsed_ms = t0.elapsed().as_secs_f64() * 1000.0;

        assert_eq!(store.row_ids.len(), N);
        assert_eq!(store.columns.len(), 6);
        let budget_ms = if cfg!(debug_assertions) { 2500.0 } else { 300.0 };
        crate::perf_accel::budget::check_ms("50k 3-table join", elapsed_ms, budget_ms);
    }

    #[test]
    fn scatter_query_computes_exact_correlations_and_binned_medians() {
        let bundle = build_demo_tng50_bundle();
        let store = JoinedCatalogStore::join_tables(bundle, JoinMode::Left).unwrap();
        assert_eq!(store.row_ids.len(), 500);
        // Verify Atlas TNG50-1 anchor subhalo 488530 is present
        let dossier = store.get_subhalo_dossier(488530).unwrap();
        assert_eq!(dossier.groups.len(), 5);

        let resp = store
            .query_scatter(&ScatterQueryRequest {
                x_col: "CircAbove07Frac".into(),
                y_col: "log_mh2_mhi".into(),
                color_col: Some("ExSituFrac".into()),
                x_log: false,
                y_log: false,
                color_log: false,
                filters: vec![],
                max_points: Some(500),
            })
            .unwrap();

        assert_eq!(resp.total_matched, 500);
        assert!(!resp.subsampled);
        let r = resp.pearson_r.unwrap();
        let rho = resp.spearman_rho.unwrap();
        assert!(r > 0.5, "Expected strong positive f_disk vs log(M_H2/M_HI) r, got {r}");
        assert!(rho > 0.5, "Expected strong positive Spearman rho, got {rho}");
        assert!(resp.median_y_binned.len() >= 5);
    }

    #[test]
    fn test_csv_catalog_rejects_excessive_columns_and_quadratic_short_rows() {
        // 1. > MAX_CSV_CATALOG_COLS header columns rejected immediately
        let mut wide = (0..(MAX_CSV_CATALOG_COLS + 5))
            .map(|i| format!("c{i}"))
            .collect::<Vec<_>>()
            .join(",");
        wide.push_str("\n1\n");
        let err = parse_csv_catalog_str("wide.csv", "wide.csv", &wide, ',').unwrap_err();
        assert!(
            err.contains("columns, exceeding maximum"),
            "unexpected error for wide CSV: {err}"
        );

        // 2. 4,000 header columns x 15,000 1-char short rows = 60M cells > MAX_CSV_CATALOG_CELLS
        let mut quad = (0..4_000)
            .map(|i| format!("c{i}"))
            .collect::<Vec<_>>()
            .join(",");
        quad.push('\n');
        for _ in 0..15_000 {
            quad.push_str("x\n");
        }
        let err = parse_csv_catalog_str("quad.csv", "quad.csv", &quad, ',').unwrap_err();
        assert!(
            err.contains("exceed maximum allowed cell count"),
            "unexpected error for quadratic CSV: {err}"
        );
    }

    #[test]
    fn demo_tng50_bundle_enforces_major_mergers_le_total_mergers() {
        let tables = build_demo_tng50_bundle();
        let merger_tbl = tables
            .iter()
            .find(|t| t.columns.iter().any(|c| c.meta.key == "NumMajorMergersTotal"))
            .expect("demo bundle must contain merger table");
        let tot = merger_tbl
            .columns
            .iter()
            .find(|c| c.meta.key == "NumMergersTotal")
            .unwrap();
        let maj = merger_tbl
            .columns
            .iter()
            .find(|c| c.meta.key == "NumMajorMergersTotal")
            .unwrap();
        for i in 0..tot.values.len() {
            assert!(
                maj.values[i] <= tot.values[i],
                "row {i}: NumMajorMergersTotal ({}) > NumMergersTotal ({})",
                maj.values[i],
                tot.values[i]
            );
        }
    }

    #[test]
    fn test_wave99d_catalog_stats_golden_parity() {
        let pts: Vec<ScatterPoint> = (0..64)
            .map(|i| {
                // Include deliberate ties to exercise tie-averaged Spearman ranking
                let x = ((i / 2) as f64) * 0.25 + 9.0;
                let y = 0.72 * x - 6.1 + ((i % 5) as f64 - 2.0) * 0.08;
                ScatterPoint {
                    id: i as i64,
                    x,
                    y,
                    color: None,
                }
            })
            .collect();

        // Pearson + linear fit parity <= 1e-12
        let (r_opt, m_opt, b_opt) = compute_pearson_and_fit(&pts);
        let nf = pts.len() as f64;
        let mx = pts.iter().map(|p| p.x).sum::<f64>() / nf;
        let my = pts.iter().map(|p| p.y).sum::<f64>() / nf;
        let sxx: f64 = pts.iter().map(|p| (p.x - mx).powi(2)).sum();
        let syy: f64 = pts.iter().map(|p| (p.y - my).powi(2)).sum();
        let sxy: f64 = pts.iter().map(|p| (p.x - mx) * (p.y - my)).sum();
        let r_ref = (sxy / (sxx * syy).sqrt()).clamp(-1.0, 1.0);
        let m_ref = sxy / sxx;
        let b_ref = my - m_ref * mx;
        assert!((r_opt.unwrap() - r_ref).abs() <= 1e-12);
        assert!((m_opt.unwrap() - m_ref).abs() <= 1e-12 * m_ref.abs().max(1.0));
        assert!((b_opt.unwrap() - b_ref).abs() <= 1e-12 * b_ref.abs().max(1.0));

        // Spearman rho with ties parity <= 1e-12
        let rho_opt = compute_spearman_rho(&pts).unwrap();
        let rank_ref = |vals: &[f64]| -> Vec<f64> {
            let mut order: Vec<usize> = (0..vals.len()).collect();
            order.sort_by(|&a, &b| vals[a].total_cmp(&vals[b]));
            let mut ranks = vec![0.0; vals.len()];
            let mut i = 0;
            while i < vals.len() {
                let v0 = vals[order[i]];
                let mut j = i + 1;
                while j < vals.len()
                    && (vals[order[j]] - v0).abs() <= 1e-12 * v0.abs().max(vals[order[j]].abs())
                {
                    j += 1;
                }
                let avg = 0.5 * ((i + 1) as f64 + j as f64);
                for &idx in &order[i..j] {
                    ranks[idx] = avg;
                }
                i = j;
            }
            ranks
        };
        let rx = rank_ref(&pts.iter().map(|p| p.x).collect::<Vec<_>>());
        let ry = rank_ref(&pts.iter().map(|p| p.y).collect::<Vec<_>>());
        let rmx = rx.iter().sum::<f64>() / nf;
        let rmy = ry.iter().sum::<f64>() / nf;
        let num: f64 = (0..pts.len()).map(|i| (rx[i] - rmx) * (ry[i] - rmy)).sum();
        let dx2: f64 = (0..pts.len()).map(|i| (rx[i] - rmx).powi(2)).sum();
        let dy2: f64 = (0..pts.len()).map(|i| (ry[i] - rmy).powi(2)).sum();
        let rho_ref = (num / (dx2 * dy2).sqrt()).clamp(-1.0, 1.0);
        assert!((rho_opt - rho_ref).abs() <= 1e-12);

        // Binned medians + deterministic subsample sanity
        let bins = compute_binned_medians(&pts, 8);
        assert_eq!(bins.len(), 8);
        let sub = deterministic_stratified_subsample(&pts, 16);
        assert_eq!(sub.len(), 16);
        assert!(sub.windows(2).all(|w| w[0].x <= w[1].x));
    }

    #[test]
    fn subhalo_gas_metallicity_metadata_and_demo_bundle_use_solar_units() {
        let (_label, unit, _desc, log_rec) =
            enrich_column_metadata("SubhaloGasMetallicity", CatalogFamily::TngGroupCatalog);
        assert_eq!(unit, "Z_sun");
        assert!(log_rec);

        let tables = build_demo_tng50_bundle();
        let store = JoinedCatalogStore::join_tables(tables, JoinMode::Left).unwrap();
        let z_col = store
            .columns
            .iter()
            .find(|c| c.meta.key == "SubhaloGasMetallicity")
            .expect("demo bundle must contain SubhaloGasMetallicity");
        assert_eq!(z_col.meta.unit, "Z_sun");
        let min_z = z_col.meta.min.expect("finite min metallicity");
        let max_z = z_col.meta.max.expect("finite max metallicity");
        assert!(
            min_z >= 0.10 && max_z <= 3.0 && max_z > 0.5,
            "SubhaloGasMetallicity in demo bundle should be in Z_sun (~0.12..2.8), got [{min_z}, {max_z}]"
        );
    }

    #[test]
    fn small_magnitude_scatter_stats_match_rescaled_baseline() {
        let base_pts: Vec<ScatterPoint> = (0..32)
            .map(|i| {
                let x = 1.0 + ((i / 2) as f64) * 0.25 + (i % 3) as f64 * 0.05;
                let y = 2.5 * x - 1.2 + ((i % 4) as f64 - 1.5) * 0.1;
                ScatterPoint {
                    id: i as i64,
                    x,
                    y,
                    color: None,
                }
            })
            .collect();
        let scale = 1e-13;
        let tiny_pts: Vec<ScatterPoint> = base_pts
            .iter()
            .map(|p| ScatterPoint {
                id: p.id,
                x: p.x * scale,
                y: p.y * scale,
                color: None,
            })
            .collect();

        let (r_base, m_base, b_base) = compute_pearson_and_fit(&base_pts);
        let (r_tiny, m_tiny, b_tiny) = compute_pearson_and_fit(&tiny_pts);
        assert!((r_base.unwrap() - r_tiny.unwrap()).abs() <= 1e-12);
        assert!((m_base.unwrap() - m_tiny.unwrap()).abs() <= 1e-12);
        assert!((b_base.unwrap() * scale - b_tiny.unwrap()).abs() <= 1e-12 * scale);

        let rho_base = compute_spearman_rho(&base_pts).unwrap();
        let rho_tiny = compute_spearman_rho(&tiny_pts).unwrap();
        assert!((rho_base - rho_tiny).abs() <= 1e-12);

        let bins_base = compute_binned_medians(&base_pts, 6);
        let bins_tiny = compute_binned_medians(&tiny_pts, 6);
        assert_eq!(bins_base.len(), bins_tiny.len());
        assert!(!bins_tiny.is_empty());
        for (bb, bt) in bins_base.iter().zip(bins_tiny.iter()) {
            assert_eq!(bb.count, bt.count);
            assert!((bb.x_center * scale - bt.x_center).abs() <= 1e-12 * scale);
            assert!((bb.y_median * scale - bt.y_median).abs() <= 1e-12 * scale);
        }

        // Exact constant columns must still return None / empty without division by rounding noise
        let const_pts: Vec<ScatterPoint> = (0..8)
            .map(|i| ScatterPoint {
                id: i,
                x: 1e10,
                y: 1e10,
                color: None,
            })
            .collect();
        assert_eq!(compute_pearson_and_fit(&const_pts), (None, None, None));
        assert_eq!(compute_spearman_rho(&const_pts), None);
        assert!(compute_binned_medians(&const_pts, 4).is_empty());
    }

    #[test]
    fn csv_parser_rejects_invalid_id_cells_fractional_overflow_and_bom_comments_and_row_cap() {
        // 1. Single NaN / missing cell in ID column must error instead of row_index fallback
        let bad_nan = "SubfindID,M_star\n10,1e10\nNaN,2e10\n30,3e10\n";
        let err_nan = parse_csv_catalog_str("nan.csv", "nan.csv", bad_nan, ',').unwrap_err();
        assert!(err_nan.contains("SubfindID"), "got: {err_nan}");

        let bad_empty = "galaxy_id,M_star\n10,1e10\n,2e10\n";
        let err_empty = parse_csv_catalog_str("empty.csv", "empty.csv", bad_empty, ',').unwrap_err();
        assert!(err_empty.contains("galaxy_id"), "got: {err_empty}");

        // 2. Fractional and > i64::MAX float IDs must error
        let bad_frac = "SubfindID,M_star\n1.2,1e10\n1.4,2e10\n";
        assert!(parse_csv_catalog_str("frac.csv", "frac.csv", bad_frac, ',').is_err());

        let bad_overflow = "SubfindID,M_star\n10,1e10\n9.223372036854776e18,2e10\n";
        assert!(parse_csv_catalog_str("ovf.csv", "ovf.csv", bad_overflow, ',').is_err());

        // Exact integral float IDs in range still parse cleanly
        let ok_float = "SubfindID,M_star\n10.0,1e10\n20.0,2e10\n";
        let tbl_ok = parse_csv_catalog_str("ok.csv", "ok.csv", ok_float, ',').unwrap();
        assert_eq!(tbl_ok.row_ids, vec![10, 20]);

        // 3. UTF-8 BOM before # comment and before quoted header
        let bom_comment = "\u{feff}# metadata header\n\u{feff}\"SubfindID\",M_star\n42,1.5e11\n";
        assert_eq!(detect_delimiter("\u{feff}# tab\tcomment\nSubfindID,M_star\n1,2\n"), ',');
        let tbl_bom = parse_csv_catalog_str("bom.csv", "bom.csv", bom_comment, ',').unwrap();
        assert_eq!(tbl_bom.id_column, "SubfindID");
        assert_eq!(tbl_bom.row_ids, vec![42]);
        assert_eq!(tbl_bom.columns[0].meta.key, "SubfindID");

        // 4. Incremental > MAX_CSV_CATALOG_ROWS rejection without unbounded pre-allocation
        let mut too_many = String::from("a\n");
        for _ in 0..=MAX_CSV_CATALOG_ROWS {
            too_many.push_str("1\n");
        }
        let err_rows = parse_csv_catalog_str("many.csv", "many.csv", &too_many, ',').unwrap_err();
        assert!(err_rows.contains("rows, exceeding maximum"), "got: {err_rows}");
    }

    #[test]
    fn duplicate_join_ids_tracked_unknown_filters_rejected_and_int64_dossier_exact() {
        let t1 = CatalogTable {
            id: "t1".into(),
            name: "t1".into(),
            path: "/t1".into(),
            family: CatalogFamily::TngGroupCatalog,
            snapshot_num: Some(99),
            id_column: "SubfindID".into(),
            row_ids: vec![10, 10, 20],
            row_count: 3,
            columns: vec![
                CatalogColumn::from_i64(
                    "PreciseID",
                    CatalogFamily::TngGroupCatalog,
                    vec![9_007_199_254_740_993_i64, 1, 42],
                    None,
                    None,
                ),
                CatalogColumn::from_f64("ValA", CatalogFamily::TngGroupCatalog, vec![1.0, 2.0, 3.0], None, None),
            ],
        };
        let t2 = CatalogTable {
            id: "t2".into(),
            name: "t2".into(),
            path: "/t2".into(),
            family: CatalogFamily::TngHiH2,
            snapshot_num: Some(99),
            id_column: "SubfindID".into(),
            row_ids: vec![20, 20, 10],
            row_count: 3,
            columns: vec![CatalogColumn::from_f64(
                "ValB",
                CatalogFamily::TngHiH2,
                vec![5.0, 6.0, 7.0],
                None,
                None,
            )],
        };

        let store = JoinedCatalogStore::join_tables(vec![t1, t2], JoinMode::Left).unwrap();
        assert_eq!(store.summaries[0].duplicate_id_count, 1);
        assert_eq!(store.summaries[1].duplicate_id_count, 1);

        // Int64 > 2^53 preserved exactly in dossier str_value
        let dossier = store.get_subhalo_dossier(10).unwrap();
        let pid_field = dossier.groups[0]
            .fields
            .iter()
            .find(|f| f.key == "PreciseID")
            .unwrap();
        assert_eq!(pid_field.str_value.as_deref(), Some("9007199254740993"));

        // Unknown filter column and invalid bounds must return Err
        let err_unknown = store
            .query_scatter(&ScatterQueryRequest {
                x_col: "ValA".into(),
                y_col: "ValB".into(),
                color_col: None,
                x_log: false,
                y_log: false,
                color_log: false,
                filters: vec![ColumnFilter {
                    column: "NonExistentCol".into(),
                    min: Some(0.0),
                    max: None,
                }],
                max_points: None,
            })
            .unwrap_err();
        assert!(err_unknown.contains("Unknown filter column"), "got: {err_unknown}");

        let err_range = store
            .query_scatter(&ScatterQueryRequest {
                x_col: "ValA".into(),
                y_col: "ValB".into(),
                color_col: None,
                x_log: false,
                y_log: false,
                color_log: false,
                filters: vec![ColumnFilter {
                    column: "ValA".into(),
                    min: Some(10.0),
                    max: Some(1.0),
                }],
                max_points: None,
            })
            .unwrap_err();
        assert!(err_range.contains("Invalid filter range"), "got: {err_range}");
    }

    #[test]
    fn family_detection_avoids_substring_collisions_and_supports_camels() {
        assert_eq!(
            detect_catalog_family("generic.csv", &["part_type".into(), "mask_0".into(), "valid_out".into()]),
            CatalogFamily::GenericTabular
        );
        assert_eq!(
            detect_catalog_family("camels_lh_0001.hdf5", &["Omega_m".into(), "A_SN1".into(), "A_AGN1".into()]),
            CatalogFamily::CamelsCatalog
        );
        assert_eq!(
            detect_catalog_family("custom.hdf5", &["SubhaloGasMetallicity".into()]),
            CatalogFamily::TngGroupCatalog
        );
        assert_eq!(
            detect_catalog_family("custom.hdf5", &["k_0".into()]),
            CatalogFamily::TngClusterCoolCore
        );
    }

    #[test]
    fn csv_parser_rejects_unclosed_quote_trailing_quote_garbage_and_ragged_huge_rows() {
        // 1. Unterminated quoted field must return Err
        let unclosed = "SubfindID,notes\n1,\"unterminated\n2,ok\n";
        let err_unclosed = parse_csv_catalog_str("unclosed.csv", "unclosed.csv", unclosed, ',').unwrap_err();
        assert!(err_unclosed.contains("unterminated quoted field"), "got: {err_unclosed}");

        // 2. Non-whitespace trailing garbage after closing quote must return Err
        let trailing = "SubfindID,notes\n1,\"hello\"world\n";
        let err_trailing = parse_csv_catalog_str("trailing.csv", "trailing.csv", trailing, ',').unwrap_err();
        assert!(err_trailing.contains("after closing quote"), "got: {err_trailing}");

        // 3. Valid escaped quotes, embedded CRLF/LF newlines, and whitespace after closing quote still parse
        let valid = "SubfindID,notes,val\r\n1,\"a \"\"b\"\"\r\nc\" ,1.5\r\n2,\"x, y\",2.5\r\n";
        let tbl = parse_csv_catalog_str("valid.csv", "valid.csv", valid, ',').unwrap();
        assert_eq!(tbl.row_ids, vec![1, 2]);
        let notes = tbl.columns.iter().find(|c| c.meta.key == "notes").unwrap();
        assert_eq!(notes.str_values.as_ref().unwrap()[0], "a \"b\"\r\nc");
        assert_eq!(notes.str_values.as_ref().unwrap()[1], "x, y");

        // 4. Delimiter detection ignores tabs/commas inside quoted headers
        assert_eq!(detect_delimiter("\"Mass\\t(Msun)\",\"SFR\\t(Msun/yr)\"\n1,2\n"), ',');
        assert_eq!(detect_delimiter("\"Mass\t(Msun)\",\"SFR\t(Msun/yr)\"\n1,2\n"), ',');
        assert_eq!(detect_delimiter("\"Mass,a\"\t\"SFR,b\"\n1\t2\n"), '\t');

        // 5. Ragged rows: 2-col header + 13,000 rows x 4,000 cols = 52,000,000 cells > MAX_CSV_CATALOG_CELLS
        let mut ragged = String::from("a,b\n");
        let wide_row = {
            let mut s = String::with_capacity(4_000);
            for _ in 0..3_999 {
                s.push(',');
            }
            s.push('\n');
            s
        };
        for _ in 0..13_000 {
            ragged.push_str(&wide_row);
        }
        let err_ragged = parse_csv_catalog_str("ragged.csv", "ragged.csv", &ragged, ',').unwrap_err();
        assert!(err_ragged.contains("maximum allowed cell count"), "got: {err_ragged}");

        // 6. String column with a >64 KiB blob after row 16 is skipped instead of retained
        let mut big_blob_csv = String::from("SubfindID,notes,val\n");
        for i in 0..17 {
            if i == 16 {
                big_blob_csv.push_str(&format!("{i},\"{}\",1.0\n", "x".repeat(65_537)));
            } else {
                big_blob_csv.push_str(&format!("{i},\"\",1.0\n"));
            }
        }
        let tbl_blob = parse_csv_catalog_str("blob.csv", "blob.csv", &big_blob_csv, ',').unwrap();
        assert!(tbl_blob.columns.iter().all(|c| c.meta.key != "notes"));
        assert!(tbl_blob.columns.iter().any(|c| c.meta.key == "val"));
    }

    #[test]
    fn empty_nan_inf_filter_columns_and_numeric_sort_determinism() {
        let csv = concat!(
            "SubfindID,val_x,val_y,all_empty,all_nan,all_inf,mixed_inf\n",
            "1,1.0,2.0,,NaN,inf,inf\n",
            "2,2.0,4.0,,nan,-inf,1.5\n",
            "3,3.0,6.0,,NA,Infinity,2.5\n"
        );
        let tbl = parse_csv_catalog_str("edge.csv", "/edge.csv", csv, ',').unwrap();
        let store = JoinedCatalogStore::join_tables(vec![tbl], JoinMode::Left).unwrap();

        for filter_col in ["all_empty", "all_nan", "all_inf"] {
            let resp = store
                .query_scatter(&ScatterQueryRequest {
                    x_col: "val_x".into(),
                    y_col: "val_y".into(),
                    color_col: None,
                    x_log: false,
                    y_log: false,
                    color_log: false,
                    filters: vec![ColumnFilter {
                        column: filter_col.into(),
                        min: Some(0.0),
                        max: Some(10.0),
                    }],
                    max_points: Some(0),
                })
                .unwrap();
            assert_eq!(resp.total_matched, 0, "filter {filter_col} should match 0 rows");
            assert!(resp.points.is_empty());
            assert_eq!(resp.pearson_r, None);
            assert_eq!(resp.spearman_rho, None);
            assert_eq!(resp.slope, None);
            assert_eq!(resp.intercept, None);
            assert!(resp.median_y_binned.is_empty());
        }

        // Mixed inf column maps inf -> NaN and filters to finite rows only
        let mixed = store
            .query_scatter(&ScatterQueryRequest {
                x_col: "val_x".into(),
                y_col: "val_y".into(),
                color_col: None,
                x_log: false,
                y_log: false,
                color_log: false,
                filters: vec![ColumnFilter {
                    column: "mixed_inf".into(),
                    min: Some(1.0),
                    max: Some(3.0),
                }],
                max_points: None,
            })
            .unwrap();
        assert_eq!(mixed.total_matched, 2);
        assert_eq!(mixed.points.iter().map(|p| p.id).collect::<Vec<_>>(), vec![2, 3]);

        // Direct non-finite filter bounds and direct Inf column values are handled cleanly
        for bad_bound in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
            assert!(store
                .query_scatter(&ScatterQueryRequest {
                    x_col: "val_x".into(),
                    y_col: "val_y".into(),
                    color_col: None,
                    x_log: false,
                    y_log: false,
                    color_log: false,
                    filters: vec![ColumnFilter {
                        column: "val_x".into(),
                        min: Some(bad_bound),
                        max: None,
                    }],
                    max_points: None,
                })
                .is_err());
        }

        let direct_tbl = CatalogTable {
            id: "direct".into(),
            name: "direct".into(),
            path: "/direct".into(),
            family: CatalogFamily::GenericTabular,
            snapshot_num: None,
            id_column: "id".into(),
            row_ids: vec![1, 2, 3, 4],
            row_count: 4,
            columns: vec![
                CatalogColumn::from_f64("x", CatalogFamily::GenericTabular, vec![f64::INFINITY, f64::NEG_INFINITY, f64::NAN, -0.0], None, None),
                CatalogColumn::from_f64("y", CatalogFamily::GenericTabular, vec![1.0, 2.0, 3.0, 4.0], None, None),
            ],
        };
        assert_eq!(direct_tbl.columns[0].meta.finite_count, 1);
        assert_eq!(direct_tbl.columns[0].meta.min, Some(-0.0));
        let direct_store = JoinedCatalogStore::join_tables(vec![direct_tbl], JoinMode::Left).unwrap();
        let dr = direct_store
            .query_scatter(&ScatterQueryRequest {
                x_col: "x".into(),
                y_col: "y".into(),
                color_col: None,
                x_log: false,
                y_log: false,
                color_log: false,
                filters: vec![],
                max_points: None,
            })
            .unwrap();
        assert_eq!(dr.total_matched, 1);
        assert_eq!(dr.points[0].id, 4);

        // Stratified subsampling is deterministic even when input row order is reversed
        let pts_fwd: Vec<ScatterPoint> = (0..100)
            .map(|i| ScatterPoint {
                id: i,
                x: if i % 2 == 0 { 0.0 } else { -0.0 },
                y: i as f64,
                color: None,
            })
            .collect();
        let mut pts_rev = pts_fwd.clone();
        pts_rev.reverse();
        let sub_fwd: Vec<i64> = deterministic_stratified_subsample(&pts_fwd, 20)
            .into_iter()
            .map(|p| p.id)
            .collect();
        let sub_rev: Vec<i64> = deterministic_stratified_subsample(&pts_rev, 20)
            .into_iter()
            .map(|p| p.id)
            .collect();
        assert_eq!(sub_fwd, sub_rev);
    }

    #[test]
    fn join_tables_disambiguates_three_way_column_collisions_and_duplicate_table_ids() {
        let csv_a = "SubfindID,cat.a,a,a,a\n10,1.0,2.0,3.0,4.0\n20,5.0,6.0,7.0,8.0\n";
        let tbl_a = parse_csv_catalog_str("same.csv", "/dir_a/same.csv", csv_a, ',').unwrap();
        let tbl_b = parse_csv_catalog_str("same.csv", "/dir_b/same.csv", "SubfindID,a\n10,9.0\n20,10.0\n", ',').unwrap();
        assert_eq!(tbl_a.id, tbl_b.id);

        let store = JoinedCatalogStore::join_tables(vec![tbl_a, tbl_b], JoinMode::Left).unwrap();
        // Summary IDs must be unique while underlying table IDs remain untouched for append dedup
        assert_eq!(store.summaries[0].id, "cat:same.csv");
        assert_eq!(store.summaries[1].id, "cat:same.csv#2");
        assert_eq!(store.tables[0].id, "cat:same.csv");
        assert_eq!(store.tables[1].id, "cat:same.csv");

        // Every joined column must have a unique key represented in col_index
        assert_eq!(store.col_index.len(), store.columns.len());
        let keys: HashSet<&str> = store.columns.iter().map(|c| c.meta.key.as_str()).collect();
        assert_eq!(keys.len(), store.columns.len());
        for (idx, col) in store.columns.iter().enumerate() {
            assert_eq!(store.col_index.get(&col.meta.key), Some(&idx));
        }
    }

    #[test]
    fn unit_metadata_and_h_scaling_contract_preserve_values_and_distinguish_code_units() {
        let unit_cases: &[(&str, &str, bool)] = &[
            ("SubhaloMass", "Msun", true),
            ("SubhaloMass_1e10_Msun_h", "1e10 Msun/h", true),
            ("SubhaloMass (1e10 Msun/h)", "1e10 Msun/h", true),
            ("SubhaloMass_1e10_Msun_per_h", "1e10 Msun/h", true),
            ("m_10^10_msun_h", "1e10 Msun/h", true),
            ("m_1e10_msun", "1e10 Msun", true),
            ("mstar_msun_h", "Msun/h", true),
            ("mstar_msun_per_h", "Msun/h", true),
            ("m_h_msun", "Msun", true),
            ("mstar_msun_half", "Msun", true),
            ("m_hi_msun_h2", "Msun", true),
            ("r_ckpc_h", "ckpc/h", false),
            ("r_ckpc", "ckpc", false),
            ("r_kpc_h", "kpc/h", false),
            ("d_cmpc_h", "cMpc/h", false),
            ("d_cmpc", "cMpc", false),
            ("d_mpc_h", "Mpc/h", false),
            ("sfr_msun/yr", "Msun/yr", true),
            ("log10_mstar_msun", "dex", false),
            ("log_sfr_msun_yr", "dex", false),
            ("log10_m_1e10_msun_h", "dex", false),
        ];
        for &(key, expected_unit, expected_log) in unit_cases {
            let (_label, unit, _desc, log_rec) =
                enrich_column_metadata(key, CatalogFamily::TngGroupCatalog);
            assert_eq!(unit, expected_unit, "wrong unit for '{key}'");
            assert_eq!(log_rec, expected_log, "wrong log_recommended for '{key}'");
        }

        // CatalogColumn::from_f64 must never double-scale pre-scaled Msun or alter raw 1e10 Msun/h values
        let h = 0.6774_f64;
        let raw_code = vec![1.5_f64, 3.0_f64];
        let prescaled_msun: Vec<f64> = raw_code.iter().map(|&m| m * 1e10 / h).collect();

        let col_code = CatalogColumn::from_f64(
            "SubhaloMass",
            CatalogFamily::TngGroupCatalog,
            raw_code.clone(),
            Some("1e10 Msun/h".into()),
            None,
        );
        assert_eq!(col_code.meta.unit, "1e10 Msun/h");
        assert_eq!(col_code.values, raw_code);

        let col_phys = CatalogColumn::from_f64(
            "SubhaloMass",
            CatalogFamily::TngGroupCatalog,
            prescaled_msun.clone(),
            Some("Msun".into()),
            None,
        );
        assert_eq!(col_phys.meta.unit, "Msun");
        assert_eq!(col_phys.values, prescaled_msun);
        assert!((col_phys.values[0] - 1.5e10 / h).abs() <= 1e-3);
    }

    #[test]
    fn join_keys_reject_imprecise_or_non_finite_ids_and_handle_empty_disjoint_and_duplicates() {
        // Non-finite, missing, fractional, underflowing, and imprecise ID strings must return Err
        for bad_id in [
            "NaN",
            "inf",
            "-inf",
            "Infinity",
            "",
            "null",
            "none",
            "NA",
            "--",
            "1.5",
            "1e17",
            "9007199254740993.0e0",
            "9007199254740992.0e0",
            "9007199254740991.4",
            "9007199254740990.6",
            "5000000000000000.4",
            "1.0000000000000001",
            "1e-400",
            "0e-400",
            "+.0",
            "-.0",
            ".0",
            "1.",
            "1.25e1",
        ] {
            let csv = format!("SubfindID,val\n10,1.0\n{bad_id},2.0\n");
            let err = parse_csv_catalog_str("bad_id.csv", "bad_id.csv", &csv, ',');
            assert!(err.is_err(), "expected ID '{bad_id}' to be rejected");
        }

        // Exact scientific-notation integers strictly within (-2^53, 2^53) parse cleanly
        let sci_csv = "SubfindID,val\n1.25e2,1.0\n1200e-2,2.0\n-2.5e3,3.0\n9007199254740991.0e0,4.0\n";
        let sci_tbl = parse_csv_catalog_str("sci.csv", "/sci.csv", sci_csv, ',').unwrap();
        assert_eq!(sci_tbl.row_ids, vec![125, 12, -2500, 9_007_199_254_740_991]);

        // Exact `.0` fixed-point IDs > 2^53 must stay distinct (no silent f64 rounding collision)
        let hi_a = "SubfindID,val_a\n9007199254740992.0,1.0\n9007199254740993.0,2.0\n";
        let hi_b = "SubfindID,val_b\n9007199254740993.0,20.0\n9007199254740992.0,10.0\n";
        let t_hi_a = parse_csv_catalog_str("hi_a.csv", "/hi_a.csv", hi_a, ',').unwrap();
        let t_hi_b = parse_csv_catalog_str("hi_b.csv", "/hi_b.csv", hi_b, ',').unwrap();
        assert_eq!(t_hi_a.row_ids, vec![9_007_199_254_740_992, 9_007_199_254_740_993]);
        let hi_store = JoinedCatalogStore::join_tables(vec![t_hi_a, t_hi_b], JoinMode::Inner).unwrap();
        assert_eq!(hi_store.row_ids, vec![9_007_199_254_740_992, 9_007_199_254_740_993]);
        assert_eq!(hi_store.summaries[0].duplicate_id_count, 0);
        assert_eq!(hi_store.summaries[1].duplicate_id_count, 0);
        assert_eq!(hi_store.columns[hi_store.col_index["val_b"]].values, vec![10.0, 20.0]);

        // Empty table list, empty primary, empty secondary, and disjoint tables
        let empty_store = JoinedCatalogStore::join_tables(vec![], JoinMode::Left).unwrap();
        assert!(empty_store.is_empty());
        assert_eq!(empty_store.row_ids.len(), 0);

        let empty_tbl = CatalogTable {
            id: "empty".into(),
            name: "empty".into(),
            path: "/empty".into(),
            family: CatalogFamily::GenericTabular,
            snapshot_num: None,
            id_column: "SubfindID".into(),
            row_ids: vec![],
            row_count: 0,
            columns: vec![
                CatalogColumn::from_f64("x", CatalogFamily::GenericTabular, vec![], None, None),
                CatalogColumn::from_f64("y", CatalogFamily::GenericTabular, vec![], None, None),
            ],
        };
        let non_empty_tbl = CatalogTable {
            id: "ne".into(),
            name: "ne".into(),
            path: "/ne".into(),
            family: CatalogFamily::GenericTabular,
            snapshot_num: None,
            id_column: "SubfindID".into(),
            row_ids: vec![1, 2],
            row_count: 2,
            columns: vec![
                CatalogColumn::from_f64("x2", CatalogFamily::GenericTabular, vec![3.0, 4.0], None, None),
            ],
        };
        let left_empty_pri =
            JoinedCatalogStore::join_tables(vec![empty_tbl.clone(), non_empty_tbl.clone()], JoinMode::Left)
                .unwrap();
        assert!(left_empty_pri.row_ids.is_empty());
        let empty_q = left_empty_pri
            .query_scatter(&ScatterQueryRequest {
                x_col: "x".into(),
                y_col: "y".into(),
                color_col: None,
                x_log: false,
                y_log: false,
                color_log: false,
                filters: vec![],
                max_points: None,
            })
            .unwrap();
        assert_eq!(empty_q.total_matched, 0);
        assert!(empty_q.points.is_empty());
        assert_eq!(empty_q.pearson_r, None);
        assert_eq!(empty_q.spearman_rho, None);
        assert_eq!(empty_q.slope, None);
        assert_eq!(empty_q.intercept, None);
        assert!(empty_q.median_y_binned.is_empty());

        let inner_empty_sec =
            JoinedCatalogStore::join_tables(vec![non_empty_tbl.clone(), empty_tbl], JoinMode::Inner).unwrap();
        assert!(inner_empty_sec.row_ids.is_empty());
        assert_eq!(inner_empty_sec.summaries[0].matched_rows, 0);
        assert_eq!(inner_empty_sec.summaries[1].matched_rows, 0);

        let disjoint_b = CatalogTable {
            id: "db".into(),
            name: "db".into(),
            path: "/db".into(),
            family: CatalogFamily::GenericTabular,
            snapshot_num: None,
            id_column: "SubfindID".into(),
            row_ids: vec![10, 20],
            row_count: 2,
            columns: vec![
                CatalogColumn::from_f64("z", CatalogFamily::GenericTabular, vec![5.0, 6.0], None, None),
            ],
        };
        let left_disjoint =
            JoinedCatalogStore::join_tables(vec![non_empty_tbl.clone(), disjoint_b.clone()], JoinMode::Left)
                .unwrap();
        assert_eq!(left_disjoint.summaries[1].matched_rows, 0);
        assert_eq!(left_disjoint.columns[left_disjoint.col_index["z"]].meta.finite_count, 0);
        let inner_disjoint =
            JoinedCatalogStore::join_tables(vec![non_empty_tbl, disjoint_b], JoinMode::Inner).unwrap();
        assert!(inner_disjoint.row_ids.is_empty());

        // Inner join with duplicate IDs (including i64::MIN / i64::MAX) keeps first occurrence deterministically
        let dup_a = CatalogTable {
            id: "da".into(),
            name: "da".into(),
            path: "/da".into(),
            family: CatalogFamily::GenericTabular,
            snapshot_num: None,
            id_column: "SubfindID".into(),
            row_ids: vec![i64::MIN, i64::MIN, i64::MAX, 7, 7, 7],
            row_count: 6,
            columns: vec![
                CatalogColumn::from_f64("va", CatalogFamily::GenericTabular, vec![1.0, 99.0, 2.0, 3.0, 88.0, 77.0], None, None),
                // Deliberately shorter column must fill NaN instead of panicking
                CatalogColumn::from_f64("short", CatalogFamily::GenericTabular, vec![10.0], None, None),
            ],
        };
        let dup_b = CatalogTable {
            id: "db2".into(),
            name: "db2".into(),
            path: "/db2".into(),
            family: CatalogFamily::GenericTabular,
            snapshot_num: None,
            id_column: "SubfindID".into(),
            row_ids: vec![i64::MAX, i64::MAX, i64::MIN, 999],
            row_count: 4,
            columns: vec![
                CatalogColumn::from_f64("vb", CatalogFamily::GenericTabular, vec![20.0, 200.0, 10.0, 30.0], None, None),
            ],
        };
        let inner_dup = JoinedCatalogStore::join_tables(vec![dup_a, dup_b], JoinMode::Inner).unwrap();
        assert_eq!(inner_dup.row_ids, vec![i64::MIN, i64::MAX]);
        assert_eq!(inner_dup.summaries[0].duplicate_id_count, 3);
        assert_eq!(inner_dup.summaries[1].duplicate_id_count, 1);
        assert_eq!(inner_dup.summaries[0].matched_rows, 2);
        assert_eq!(inner_dup.summaries[1].matched_rows, 2);
        assert_eq!(inner_dup.columns[inner_dup.col_index["va"]].values, vec![1.0, 2.0]);
        assert_eq!(inner_dup.columns[inner_dup.col_index["vb"]].values, vec![10.0, 20.0]);
        let short_col = &inner_dup.columns[inner_dup.col_index["short"]];
        assert_eq!(short_col.values[0], 10.0);
        assert!(short_col.values[1].is_nan());
    }

    #[test]
    fn scatter_stats_handle_single_row_two_row_all_nan_constant_and_extreme_values() {
        let make_store = |xs: Vec<f64>, ys: Vec<f64>, cs: Option<Vec<f64>>| {
            let n = xs.len();
            let mut cols = vec![
                CatalogColumn::from_f64("x", CatalogFamily::GenericTabular, xs, None, None),
                CatalogColumn::from_f64("y", CatalogFamily::GenericTabular, ys, None, None),
            ];
            if let Some(c) = cs {
                cols.push(CatalogColumn::from_f64("c", CatalogFamily::GenericTabular, c, None, None));
            }
            let tbl = CatalogTable {
                id: "stats".into(),
                name: "stats".into(),
                path: "/stats".into(),
                family: CatalogFamily::GenericTabular,
                snapshot_num: None,
                id_column: "SubfindID".into(),
                row_ids: (0..n as i64).collect(),
                row_count: n,
                columns: cols,
            };
            JoinedCatalogStore::join_tables(vec![tbl], JoinMode::Left).unwrap()
        };
        let query = |store: &JoinedCatalogStore, color: Option<&str>, x_log: bool| {
            store
                .query_scatter(&ScatterQueryRequest {
                    x_col: "x".into(),
                    y_col: "y".into(),
                    color_col: color.map(str::to_string),
                    x_log,
                    y_log: false,
                    color_log: color.is_some(),
                    filters: vec![],
                    max_points: None,
                })
                .unwrap()
        };

        // 1. Single-row table
        let r1 = query(&make_store(vec![2.0], vec![5.0], Some(vec![-1.0])), Some("c"), false);
        assert_eq!(r1.total_matched, 1);
        assert_eq!(r1.points[0].color, None);
        assert_eq!((r1.pearson_r, r1.spearman_rho, r1.slope, r1.intercept), (None, None, None, None));
        assert!(r1.median_y_binned.is_empty());

        // 2. Two-row table
        let r2 = query(&make_store(vec![1.0, 2.0], vec![3.0, 4.0], None), None, false);
        assert_eq!(r2.total_matched, 2);
        assert_eq!((r2.pearson_r, r2.spearman_rho, r2.slope, r2.intercept), (None, None, None, None));
        assert!(r2.median_y_binned.is_empty());

        // 3. All-NaN X and all-NaN Y
        let r_nan_x = query(
            &make_store(vec![f64::NAN; 8], (0..8).map(|i| i as f64).collect(), None),
            None,
            false,
        );
        assert_eq!(r_nan_x.total_matched, 0);
        assert_eq!((r_nan_x.pearson_r, r_nan_x.spearman_rho, r_nan_x.slope, r_nan_x.intercept), (None, None, None, None));

        let r_nan_y = query(
            &make_store((0..8).map(|i| i as f64).collect(), vec![f64::NAN; 8], None),
            None,
            false,
        );
        assert_eq!(r_nan_y.total_matched, 0);

        // 4. Zero-variance X with varying Y, and varying X with zero-variance Y
        let r_const_x = query(
            &make_store(vec![4.0; 10], (0..10).map(|i| i as f64).collect(), Some(vec![f64::NAN; 10])),
            Some("c"),
            false,
        );
        assert_eq!(r_const_x.total_matched, 10);
        assert!(r_const_x.points.iter().all(|p| p.color.is_none()));
        assert_eq!(
            (r_const_x.pearson_r, r_const_x.spearman_rho, r_const_x.slope, r_const_x.intercept),
            (None, None, None, None)
        );
        assert!(r_const_x.median_y_binned.is_empty());

        let r_const_y = query(
            &make_store((0..36).map(|i| i as f64).collect(), vec![7.5; 36], None),
            None,
            false,
        );
        assert_eq!(r_const_y.pearson_r, None);
        assert_eq!(r_const_y.spearman_rho, None);
        assert_eq!(r_const_y.slope, Some(0.0));
        assert_eq!(r_const_y.intercept, Some(7.5));
        assert!(!r_const_y.median_y_binned.is_empty());
        assert!(r_const_y.median_y_binned.iter().all(|b| b.y_median == 7.5 && b.y_p16 == 7.5 && b.y_p84 == 7.5));

        // 5. Log-axis drops non-positive values without NaN/Inf
        let r_log = query(&make_store(vec![-2.0, -0.0, 0.0, 1.0, 10.0, 100.0], vec![1.0, 2.0, 3.0, 4.0, 5.0, 6.0], None), None, true);
        assert_eq!(r_log.total_matched, 3);
        assert!((r_log.pearson_r.unwrap() - 1.0).abs() <= 1e-12);
        assert!((r_log.slope.unwrap() - 1.0).abs() <= 1e-12);

        // 6. Extreme finite values: constant 1e308 Y must not emit Inf intercept;
        //    [-1e308, 0, 1e308] Y must not falsely report a flat slope = 0.0
        let huge_const = query(&make_store(vec![1.0, 2.0, 3.0], vec![1e308, 1e308, 1e308], None), None, false);
        assert_eq!(huge_const.pearson_r, None);
        assert_eq!(huge_const.slope, Some(0.0));
        assert_eq!(huge_const.intercept, Some(1e308));
        assert!(huge_const.intercept.unwrap().is_finite());

        let huge_span = query(&make_store(vec![1.0, 2.0, 3.0], vec![-1e308, 0.0, 1e308], None), None, false);
        assert_eq!(
            (huge_span.pearson_r, huge_span.slope, huge_span.intercept),
            (None, None, None)
        );

        let huge_cluster = query(
            &make_store(vec![1e308, 1.01e308, 1.02e308], vec![1.0, 2.0, 3.0], None),
            None,
            false,
        );
        assert!((huge_cluster.pearson_r.unwrap() - 1.0).abs() <= 1e-12);
        assert!(huge_cluster.slope.unwrap().is_finite());
        assert!(huge_cluster.intercept.unwrap().is_finite());

        // 7. Direct helper calls with non-finite points never emit NaN/Inf or panic
        let nf_pts = vec![
            ScatterPoint { id: 0, x: f64::NAN, y: 1.0, color: None },
            ScatterPoint { id: 1, x: 2.0, y: f64::INFINITY, color: None },
            ScatterPoint { id: 2, x: 3.0, y: 4.0, color: None },
            ScatterPoint { id: 3, x: 4.0, y: 5.0, color: None },
            ScatterPoint { id: 4, x: 5.0, y: 6.0, color: None },
            ScatterPoint { id: 5, x: 6.0, y: 7.0, color: None },
        ];
        assert_eq!(compute_pearson_and_fit(&nf_pts), (None, None, None));
        assert_eq!(compute_spearman_rho(&nf_pts), None);
        assert!(compute_binned_medians(&nf_pts, 4).is_empty());
    }
}
