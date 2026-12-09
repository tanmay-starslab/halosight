/**
 * Human-readable labels for Rust `SimCodeKind` / `SimFormat` enum names and bridge reader strings.
 * Prevents raw enum names like `YtGeneric` or `AthenaPP` from leaking into dataset cards and modals.
 */
export const SIM_CODE_LABELS: Record<string, string> = {
  arepotng: 'AREPO / TNG',
  arepo_tng: 'AREPO / TNG',
  gizmofire: 'GIZMO / FIRE-2',
  gizmo_fire: 'GIZMO / FIRE-2',
  simba: 'SIMBA',
  gadget4: 'Gadget-4',
  eagle: 'EAGLE',
  swift: 'SWIFT',
  athenagrid: 'Athena++ Grid',
  athena_grid: 'Athena++ Grid',
  athenapp: 'Athena++',
  athena_pp: 'Athena++',
  ramses: 'RAMSES AMR',
  enzo: 'Enzo AMR',
  enzogrid: 'Enzo AMR Grid',
  enzo_grid: 'Enzo AMR Grid',
  ytgeneric: 'Read via yt',
  yt_generic: 'Read via yt',
  amryt: 'Read via yt',
  amr_yt: 'Read via yt',
  'amr-yt': 'Read via yt',
  fitscube: 'FITS 3D Cube',
  fits_cube: 'FITS 3D Cube',
  numpynpz: 'NPZ Volume',
  numpy_npz: 'NPZ Volume',
  generichdf5: 'HDF5 Simulation',
  generic_hdf5: 'HDF5 Simulation',
  cgsbinary: 'CGS1 Binary',
  cgs_binary: 'CGS1 Binary',
};

const GENERIC_YT_CODES = new Set(['ytgeneric', 'yt_generic', 'amryt', 'amr_yt', 'amr-yt', '']);

/**
 * Format a raw simulation code / format string into a user-facing label.
 */
export function formatSimCodeLabel(
  rawCode: string,
  isFitsCube = false,
  lowerPath = '',
): string {
  const trimmed = rawCode.trim();
  if (trimmed) {
    const mapped = SIM_CODE_LABELS[trimmed.toLowerCase()];
    if (mapped) return mapped;
    return trimmed;
  }
  if (isFitsCube) return 'FITS 3D Cube';
  if (/\.(npz|npy)$/.test(lowerPath)) return 'NPZ Volume';
  return 'HDF5 Simulation';
}

/**
 * Resolve the user-facing suite/reader label for a loaded local snapshot.
 * When the bridge reported a `reader` string (e.g. `"yt 4.4.0 (flash_hdf5)"`),
 * prefer it over generic enum labels like `YtGeneric` or `amr-yt`.
 */
export function resolveSnapshotSuiteLabel(
  rawCode: string | undefined,
  reader: string | undefined,
  fallbackLabel = 'HDF5 Simulation',
): string {
  const cleanReader = reader?.trim() ?? '';
  const cleanCode = rawCode?.trim() ?? '';
  if (cleanReader && GENERIC_YT_CODES.has(cleanCode.toLowerCase())) {
    return cleanReader;
  }
  if (cleanCode) {
    return formatSimCodeLabel(cleanCode);
  }
  if (cleanReader) {
    return cleanReader;
  }
  return fallbackLabel;
}
