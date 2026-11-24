//! Cosmic Gas Studio — Pure-Rust Astrophysical Core Engine (`cgs-core`).
//!
//! Modules:
//! - [`snapshot`]: Native simulation snapshot loader (`.cgs-snap`, `.npz`, HDF5 via zero-copy bridge),
//!   Springel & Hernquist (2003) eEOS cold-phase reconstruction, and synthetic benchmark halos.
//! - [`ionization`]: 16-ion atomic data and fast analytic CIE + PIE ionization equilibrium tables.
//! - [`raycast`]: Multi-core KD-tree Voronoi/SPH native 3D ray caster.
//! - [`voigt`]: Exact FP64 Faddeeva/Voigt profile synthesizer, Gaussian LSF convolver,
//!   deterministic photon noise, and multi-component Voigt fitter.
//! - [`volume`]: Dynamic on-demand $N^3$ voxelizer with TEMET derived thermodynamic fields
//!   (`Pth`, `K`, `EM`, `tcool`, `Mach`) and 3D emission surface-brightness kernels.
//! - [`atlas`]: Unified 4-scale Hugging Face Atlas registry (ISM, CGM, ICM, IGM) + disk cache.

pub mod atlas;
pub mod ionization;
pub mod raycast;
pub mod snapshot;
pub mod voigt;
pub mod volume;

pub use atlas::{AtlasEntry, AtlasRegistry, AtlasScale, DiskCache};
pub use ionization::{all_16_ion_densities, ion_fraction, ion_number_density, IonId, IonSpec, ALL_IONS};
pub use raycast::{RayCastResult, RayCellSample, RaySpec, SpatialIndex};
pub use snapshot::{GasSnapshot, SimFormat, SnapshotError, SnapshotMeta};
pub use voigt::{
    convolve_lsf, faddeeva_voigt_h, fit_voigt_components, synthesize_all_16_ions,
    synthesize_ion_spectrum, IonSpectrum, SynthesisConfig, VoigtComponent, VoigtFitResult,
};
pub use volume::{voxelize_cube, VolumeCube, VolumeField, VolumeRequest};

pub const ENGINE_VERSION: &str = env!("CARGO_PKG_VERSION");
