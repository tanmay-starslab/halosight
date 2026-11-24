//! Unified 4-Scale Hugging Face Atlas Registry (ISM, CGM, ICM, IGM) + Local Disk Cache.
//!
//! Indexes all 4 public portals:
//! - **ISM**: 6 regimes (`31 AU -- 1 kpc`)
//! - **CGM**: 507 galaxies (`12 pc -- 400 kpc`)
//! - **ICM**: 382 clusters (`15 kpc -- 4 Mpc`)
//! - **IGM**: 6 whole-box volumes (`25 kpc -- 303 Mpc`)

use serde::{Deserialize, Serialize};
use std::fs;
use std::io;
use std::path::{Component, Path, PathBuf};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "UPPERCASE")]
pub enum AtlasScale {
    Ism,
    Cgm,
    Icm,
    Igm,
}

impl AtlasScale {
    pub fn from_slug(s: &str) -> Option<Self> {
        match s.trim().to_ascii_lowercase().as_str() {
            "ism" | "multiphase-ism" => Some(Self::Ism),
            "cgm" | "cgm-atlas" => Some(Self::Cgm),
            "icm" | "icm-atlas" => Some(Self::Icm),
            "igm" | "igm-atlas" => Some(Self::Igm),
            _ => None,
        }
    }

    pub fn slug(self) -> &'static str {
        match self {
            Self::Ism => "ism",
            Self::Cgm => "cgm",
            Self::Icm => "icm",
            Self::Igm => "igm",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AtlasEntry {
    pub scale: AtlasScale,
    pub slug: String,
    pub title: String,
    pub object_count: usize,
    pub object_label: String,
    pub spatial_range: String,
    pub min_scale_kpc: f64,
    pub max_scale_kpc: f64,
    pub hf_repo_id: String,
    pub hf_base_url: String,
    pub portal_url: String,
    pub simulations: Vec<String>,
}

/// Unified 4-scale catalog registry spanning 9 orders of magnitude in cosmic gas scale.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AtlasRegistry {
    pub atlases: Vec<AtlasEntry>,
}

impl Default for AtlasRegistry {
    fn default() -> Self {
        Self::new()
    }
}

impl AtlasRegistry {
    pub fn new() -> Self {
        Self {
            atlases: vec![
                AtlasEntry {
                    scale: AtlasScale::Ism,
                    slug: "ism".into(),
                    title: "Multiphase ISM Atlas".into(),
                    object_count: 6,
                    object_label: "ISM regimes".into(),
                    spatial_range: "31 AU – 1 kpc".into(),
                    min_scale_kpc: 1.5e-7,
                    max_scale_kpc: 1.0,
                    hf_repo_id: "tanmay-starslab/multiphase-ism".into(),
                    hf_base_url: "https://huggingface.co/datasets/tanmay-starslab/multiphase-ism/resolve/main".into(),
                    portal_url: "https://tanmay-starslab.github.io/multiphase-ism/".into(),
                    simulations: vec!["TIGRESS".into(), "SILCC".into(), "STARFORGE".into()],
                },
                AtlasEntry {
                    scale: AtlasScale::Cgm,
                    slug: "cgm".into(),
                    title: "Circumgalactic Medium (CGM) Atlas".into(),
                    object_count: 507,
                    object_label: "galaxies".into(),
                    spatial_range: "12 pc – 400 kpc".into(),
                    min_scale_kpc: 0.012,
                    max_scale_kpc: 400.0,
                    hf_repo_id: "tanmay-starslab/cgm-atlas".into(),
                    hf_base_url: "https://huggingface.co/datasets/tanmay-starslab/cgm-atlas/resolve/main".into(),
                    portal_url: "https://tanmay-starslab.github.io/cgm-atlas/".into(),
                    simulations: vec![
                        "TNG50-1".into(),
                        "FIRE-2".into(),
                        "EAGLE".into(),
                        "SIMBA".into(),
                        "FOGGIE".into(),
                    ],
                },
                AtlasEntry {
                    scale: AtlasScale::Icm,
                    slug: "icm".into(),
                    title: "Intracluster Medium (ICM) Atlas".into(),
                    object_count: 382,
                    object_label: "galaxy clusters".into(),
                    spatial_range: "15 kpc – 4 Mpc".into(),
                    min_scale_kpc: 15.0,
                    max_scale_kpc: 4_000.0,
                    hf_repo_id: "tanmay-starslab/icm-atlas".into(),
                    hf_base_url: "https://huggingface.co/datasets/tanmay-starslab/icm-atlas/resolve/main".into(),
                    portal_url: "https://tanmay-starslab.github.io/icm-atlas/".into(),
                    simulations: vec!["TNG-Cluster".into(), "TNG300-1".into(), "Magneticum".into()],
                },
                AtlasEntry {
                    scale: AtlasScale::Igm,
                    slug: "igm".into(),
                    title: "Intergalactic Medium (IGM) Atlas".into(),
                    object_count: 6,
                    object_label: "whole-box volumes".into(),
                    spatial_range: "25 kpc – 303 Mpc".into(),
                    min_scale_kpc: 25.0,
                    max_scale_kpc: 303_000.0,
                    hf_repo_id: "tanmay-starslab/igm-atlas".into(),
                    hf_base_url: "https://huggingface.co/datasets/tanmay-starslab/igm-atlas/resolve/main".into(),
                    portal_url: "https://tanmay-starslab.github.io/igm-atlas/".into(),
                    simulations: vec!["TNG300-1".into(), "TNG100-1".into(), "TNG50-1".into(), "CAMELS".into()],
                },
            ],
        }
    }

    pub fn get(&self, scale: AtlasScale) -> Option<&AtlasEntry> {
        self.atlases.iter().find(|a| a.scale == scale)
    }

    /// Resolve a proxy path like `cgm/catalog.json` or `icm/volumes/cluster_0.bin`
    /// into `(AtlasEntry, relative_subpath, upstream_hf_url)`.
    pub fn resolve_hf_url(&self, proxy_path: &str) -> Option<(&AtlasEntry, String, String)> {
        let trimmed = proxy_path.trim_start_matches('/');
        let mut parts = trimmed.splitn(2, '/');
        let scale_slug = parts.next()?;
        let rel = parts.next()?.trim_start_matches('/');
        if rel.is_empty() {
            return None;
        }
        let scale = AtlasScale::from_slug(scale_slug)?;
        let entry = self.get(scale)?;
        let url = format!("{}/{}", entry.hf_base_url, rel);
        Some((entry, rel.to_string(), url))
    }
}

/// Local disk cache for Hugging Face atlas artifacts with path-traversal protection.
#[derive(Debug, Clone)]
pub struct DiskCache {
    root: PathBuf,
}

impl DiskCache {
    pub fn new(root: impl Into<PathBuf>) -> Self {
        Self { root: root.into() }
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    /// Compute a safe cache file path under `self.root` for `(scale, rel_path)`.
    pub fn safe_path(&self, scale: AtlasScale, rel_path: &str) -> Option<PathBuf> {
        let mut out = self.root.join(scale.slug());
        for comp in Path::new(rel_path).components() {
            match comp {
                Component::Normal(seg) => out.push(seg),
                Component::CurDir => {}
                Component::ParentDir | Component::RootDir | Component::Prefix(_) => return None,
            }
        }
        Some(out)
    }

    pub fn read_cached(&self, scale: AtlasScale, rel_path: &str) -> Option<Vec<u8>> {
        let path = self.safe_path(scale, rel_path)?;
        fs::read(path).ok()
    }

    pub fn write_cached(&self, scale: AtlasScale, rel_path: &str, bytes: &[u8]) -> io::Result<PathBuf> {
        let path = self
            .safe_path(scale, rel_path)
            .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "Unsafe cache path"))?;
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
        }
        fs::write(&path, bytes)?;
        Ok(path)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_atlas_registry_4_scales() {
        let reg = AtlasRegistry::new();
        assert_eq!(reg.atlases.len(), 4);
        let (entry, rel, url) = reg.resolve_hf_url("cgm/catalog.json").unwrap();
        assert_eq!(entry.object_count, 507);
        assert_eq!(rel, "catalog.json");
        assert!(url.starts_with("https://huggingface.co/datasets/tanmay-starslab/cgm-atlas"));
    }

    #[test]
    fn test_disk_cache_rejects_traversal() {
        let cache = DiskCache::new("/tmp/cgs-test-cache");
        assert!(cache.safe_path(AtlasScale::Cgm, "../../etc/passwd").is_none());
        assert!(cache.safe_path(AtlasScale::Icm, "clusters/halo_0.bin").is_some());
    }
}
