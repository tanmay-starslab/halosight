/**
 * Toolkit engine badges. `/api/toolkits/<id>/run` computes with the built-in Rust engine for every
 * toolkit except pyneb and rbcodes (docs/TOOLKIT_UPSTREAM_MATRIX.md), so an installed upstream
 * package is reported as detected, never as a second engine that runs.
 */

export const DETECTED_ONLY_TOOLTIP =
  'Installed; Run still uses the built-in Rust engine and the package is used by the exported script';

/** Badge text for a toolkit whose upstream package is installed but not executed by Run. */
export function detectedOnlyLabel(packages: string): string {
  return `Native Rust, ${packages.replace(/\s+/g, ' ').replace(/ ,/g, ',').trim()} detected`;
}

/** Set a badge to the detected-only label with its explanatory tooltip. */
export function setDetectedOnlyBadge(el: HTMLElement, packages: string): void {
  el.textContent = detectedOnlyLabel(packages);
  el.dataset.tooltip = DETECTED_ONLY_TOOLTIP;
}
