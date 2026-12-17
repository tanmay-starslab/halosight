/**
 * Toolkit engine badges. A badge only says what is installed. Which engine produced a result is
 * said by the provenance line under each run (`engineProvenanceLine.ts`), built from the server's
 * `engine_provenance` record.
 */

export const DETECTED_ONLY_TOOLTIP =
  'Installed. The line under the result says which engine ran';

/** Badge text for a toolkit whose upstream package is installed. */
export function detectedOnlyLabel(packages: string): string {
  return `${packages.replace(/\s+/g, ' ').replace(/ ,/g, ',').trim()} installed`;
}

/** Set a badge to the detected-only label with its explanatory tooltip. */
export function setDetectedOnlyBadge(el: HTMLElement, packages: string): void {
  el.textContent = detectedOnlyLabel(packages);
  el.dataset.tooltip = DETECTED_ONLY_TOOLTIP;
}
