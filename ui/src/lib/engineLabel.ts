/**
 * Toolkit engine badges. A badge only says what is installed. Which engine produced a result is
 * said by the provenance line under each run (`engineProvenanceLine.ts`), built from the server's
 * `engine_provenance` record.
 */

export const DETECTED_ONLY_TOOLTIP =
  'Installed. The line under the result says which engine ran';

function stripControlChars(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    out += code < 0x20 || code === 0x7f ? ' ' : raw[i];
  }
  return out;
}

/** Badge text for a toolkit whose upstream package is installed. */
export function detectedOnlyLabel(packages: string): string {
  if (typeof packages !== 'string') return 'Installed';
  const cleaned = stripControlChars(packages)
    .replace(/\s+/g, ' ')
    .replace(/\s*,\s*/g, ', ')
    .replace(/(?:,\s*){2,}/g, ', ')
    .trim()
    .replace(/^(?:,\s*)+|(?:\s*,)+$/g, '')
    .trim();
  return cleaned ? `${cleaned} installed` : 'Installed';
}

/** Set a badge to the detected-only label with its explanatory tooltip. */
export function setDetectedOnlyBadge(el: HTMLElement, packages: string): void {
  if (!el) return;
  el.textContent = detectedOnlyLabel(packages);
  el.dataset.tooltip = DETECTED_ONLY_TOOLTIP;
}
