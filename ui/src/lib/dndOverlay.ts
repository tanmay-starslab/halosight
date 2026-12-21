import '../styles/dnd-overlay.css';

/**
 * Lazily mounts the window-wide astronomy file drag-and-drop overlay so its
 * DOM subtree and stylesheet (`dnd-overlay.css`) stay off the critical startup path.
 */
export function mountWindowDndOverlay(root: HTMLElement): HTMLElement {
  if (!root || typeof root.querySelector !== 'function' || typeof root.appendChild !== 'function') {
    throw new TypeError('mountWindowDndOverlay requires a valid root HTMLElement');
  }
  const existing = root.querySelector<HTMLElement>('[data-slot="window-dnd-overlay"]');
  if (existing) return existing;

  const doc = root.ownerDocument || (typeof document !== 'undefined' ? document : null);
  if (!doc || typeof doc.createElement !== 'function') {
    throw new Error('mountWindowDndOverlay requires an active document');
  }

  const overlay = doc.createElement('div');
  overlay.className = 'cgs-dnd-overlay';
  overlay.dataset.slot = 'window-dnd-overlay';
  overlay.setAttribute('role', 'region');
  overlay.setAttribute(
    'aria-label',
    'Drop astronomy data file (.fits, .fits.gz, .hdf5, .h5, .csv, .tsv, .reg, .tipsy, .enzo, .ipac)',
  );
  overlay.setAttribute('aria-hidden', 'true');
  overlay.innerHTML = `
    <div class="cgs-dnd-card">
      <div class="cgs-dnd-icon" aria-hidden="true">
        <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round">
          <path d="M12 3v11"/>
          <path d="M7.5 9.5L12 14l4.5-4.5"/>
          <path d="M4 15.5v2.2A2.3 2.3 0 0 0 6.3 20h11.4a2.3 2.3 0 0 0 2.3-2.3v-2.2"/>
        </svg>
      </div>
      <div class="cgs-dnd-title">Drop FITS, HDF5, Simulation, Spectrum, or DS9 Region</div>
      <div class="cgs-dnd-sub">
        Auto-routes to 2D Maps, Spectra, Universal Importer, or 3D View workspace
      </div>
      <div class="cgs-dnd-badges mono">
        <span>.fits / .fits.gz</span>
        <span>.hdf5 / .h5</span>
        <span>.csv / .tsv</span>
        <span>.reg</span>
        <span>.tipsy / .enzo / .ipac</span>
      </div>
    </div>
  `;
  root.appendChild(overlay);
  return overlay;
}
