/**
 * Unified 16x16 Single-Copy SVG <symbol> Icon Sprite (SF-Symbol proportioned, stroke-width: 1.5).
 *
 * Replaces scattered inline chrome SVGs and raw Unicode glyphs (?, ✕, ★, ↻, ⬡) with a single
 * crisp vector sprite mounted once into document.body.
 */

export type IconName =
  | 'sidebar'
  | 'chevron-left'
  | 'search'
  | 'sun'
  | 'moon'
  | 'sound-on'
  | 'sound-off'
  | 'refresh'
  | 'ask'
  | 'github'
  | 'help'
  | 'close'
  | 'star'
  | 'star-filled'
  | 'hex'
  | 'pin'
  | 'download'
  | 'sliders'
  | 'folder'
  | 'folder-layers'
  | 'file'
  | 'cvd'
  | 'alert'
  | 'shield-check'
  | 'compare'
  | 'explainer'
  | 'scatter'
  | 'history-tree'
  | 'ifu-cube'
  | 'morph-web'
  | 'shockwave'
  | 'timeseries'
  | 'radio-dish'
  | 'mhd-field'
  | 'jwst-prism'
  | 'server-cluster'
  | 'fullscreen'
  | 'exit-fullscreen'
  | 'settings'
  | 'eye'
  | 'eye-off'
  | 'terminal';

const SPRITE_ID = 'cgs-icon-sprite';

const VALID_ICON_NAMES: ReadonlySet<IconName> = new Set<IconName>([
  'sidebar',
  'chevron-left',
  'search',
  'sun',
  'moon',
  'sound-on',
  'sound-off',
  'refresh',
  'ask',
  'github',
  'help',
  'close',
  'star',
  'star-filled',
  'hex',
  'pin',
  'download',
  'sliders',
  'folder',
  'folder-layers',
  'file',
  'cvd',
  'alert',
  'shield-check',
  'compare',
  'explainer',
  'scatter',
  'history-tree',
  'ifu-cube',
  'morph-web',
  'shockwave',
  'timeseries',
  'radio-dish',
  'mhd-field',
  'jwst-prism',
  'server-cluster',
  'fullscreen',
  'exit-fullscreen',
  'settings',
  'eye',
  'eye-off',
  'terminal',
]);

const DEFAULT_ICON_SIZE = 14;
const MIN_ICON_SIZE = 1;
const MAX_ICON_SIZE = 512;

function normalizeIconSize(size: unknown): number {
  if (typeof size !== 'number' || !Number.isFinite(size) || size <= 0) {
    return DEFAULT_ICON_SIZE;
  }
  return Math.max(MIN_ICON_SIZE, Math.min(MAX_ICON_SIZE, size));
}

function sanitizeIconClasses(extraClass: unknown): string {
  if (typeof extraClass !== 'string' || !extraClass.trim()) return 'cgs-icon';
  const safeTokens = extraClass
    .trim()
    .split(/\s+/)
    .filter((tok) => tok.length > 0 && /^[A-Za-z0-9_.:-]+$/.test(tok));
  return safeTokens.length > 0 ? `cgs-icon ${safeTokens.join(' ')}` : 'cgs-icon';
}

function isValidIconName(name: unknown): name is IconName {
  return typeof name === 'string' && VALID_ICON_NAMES.has(name as IconName);
}

const SPRITE_MARKUP = `
<svg id="${SPRITE_ID}" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false" style="position:absolute;width:0;height:0;overflow:hidden;pointer-events:none">
  <defs>
    <symbol id="cgs-sidebar" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
      <rect x="2" y="2.5" width="12" height="11" rx="1.8"/>
      <path d="M6 2.5v11"/>
    </symbol>
    <symbol id="cgs-chevron-left" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
      <path d="M10 3.5L5.5 8 10 12.5"/>
    </symbol>
    <symbol id="cgs-search" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
      <circle cx="7.2" cy="7.2" r="4.6"/>
      <path d="M13.5 13.5l-2.9-2.9"/>
    </symbol>
    <symbol id="cgs-sun" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
      <circle cx="8" cy="8" r="2.9"/>
      <path d="M8 1.6v1.5M8 12.9v1.5M1.6 8h1.5M12.9 8h1.5M3.5 3.5l1.1 1.1M11.4 11.4l1.1 1.1M12.5 3.5l-1.1 1.1M4.6 11.4l-1.1 1.1"/>
    </symbol>
    <symbol id="cgs-moon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
      <path d="M13.2 9.8A5.6 5.6 0 0 1 6.2 2.8a5.6 5.6 0 1 0 7 7z"/>
    </symbol>
    <symbol id="cgs-sound-on" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
      <path d="M2.5 6h2.6l3.4-2.8v9.6L5.1 10H2.5z"/>
      <path d="M11 5.5a3.5 3.5 0 0 1 0 5"/>
      <path d="M12.9 3.6a6 6 0 0 1 0 8.8"/>
    </symbol>
    <symbol id="cgs-sound-off" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
      <path d="M2.5 6h2.6l3.4-2.8v9.6L5.1 10H2.5z"/>
      <path d="M11 6l3.5 4M14.5 6L11 10"/>
    </symbol>
    <symbol id="cgs-refresh" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
      <path d="M13.5 8a5.5 5.5 0 1 1-1.35-3.62"/>
      <path d="M13.5 2.5v2.9h-2.9"/>
    </symbol>
    <symbol id="cgs-ask" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
      <path d="M8 1.8L9.6 5.9 13.8 7.5 9.6 9.1 8 13.2 6.4 9.1 2.2 7.5 6.4 5.9z"/>
      <path d="M12.6 2.1v2.1M11.55 3.15h2.1"/>
    </symbol>
    <symbol id="cgs-github" viewBox="0 0 16 16" fill="currentColor">
      <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38l-.01-1.49c-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82a7.6 7.6 0 0 1 4 0c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48l-.01 2.2c0 .21.15.46.55.38A8 8 0 0 0 16 8c0-4.42-3.58-8-8-8z"/>
    </symbol>
    <symbol id="cgs-help" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
      <circle cx="8" cy="8" r="6"/>
      <path d="M6.1 6.1a2 2 0 0 1 3.7 1c0 1.2-1.8 1.4-1.8 2.6"/>
      <path d="M8 12.1h.01"/>
    </symbol>
    <symbol id="cgs-close" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
      <path d="M4 4l8 8M12 4l-8 8"/>
    </symbol>
    <symbol id="cgs-star" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
      <path d="M8 2.1l1.8 3.65 4.02.58-2.91 2.84.69 4.01L8 11.28l-3.6 1.9.69-4.01-2.91-2.84 4.02-.58z"/>
    </symbol>
    <symbol id="cgs-star-filled" viewBox="0 0 16 16" fill="currentColor" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round">
      <path d="M8 2.1l1.8 3.65 4.02.58-2.91 2.84.69 4.01L8 11.28l-3.6 1.9.69-4.01-2.91-2.84 4.02-.58z"/>
    </symbol>
    <symbol id="cgs-hex" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
      <path d="M8 1.8l5.2 3v6.4L8 14.2l-5.2-3V4.8z"/>
    </symbol>
    <symbol id="cgs-pin" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
      <path d="M9.5 2.5L13.5 6.5L10 10L9 13.5L6.5 11L2.5 13.5L5 9.5L2.5 7L6 6L9.5 2.5Z"/>
    </symbol>
    <symbol id="cgs-download" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
      <path d="M8 2.2v8M4.6 7.1L8 10.5l3.4-3.4M2.5 13.2h11"/>
    </symbol>
    <symbol id="cgs-sliders" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
      <path d="M2.5 4.5h11M2.5 8h11M2.5 11.5h11"/>
      <circle cx="5.5" cy="4.5" r="1.4" fill="currentColor"/>
      <circle cx="10.5" cy="8" r="1.4" fill="currentColor"/>
      <circle cx="6.8" cy="11.5" r="1.4" fill="currentColor"/>
    </symbol>
    <symbol id="cgs-folder" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
      <path d="M1.8 3.5h4.2l1.4 1.6h6.8v7.4H1.8z"/>
    </symbol>
    <symbol id="cgs-folder-layers" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
      <path d="M1.8 3.5h4.2l1.4 1.6h6.8v7.4H1.8z"/>
      <path d="M4.8 8.6h6.4M4.8 10.6h4.2"/>
    </symbol>
    <symbol id="cgs-file" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
      <path d="M3.5 1.8h6l3 3v9.4h-9z"/>
      <path d="M9.5 1.8v3h3M5.5 8.5h5M5.5 11h3.5"/>
    </symbol>
    <symbol id="cgs-cvd" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
      <path d="M1.6 8s2.4-4 6.4-4 6.4 4 6.4 4-2.4 4-6.4 4-6.4-4-6.4-4z"/>
      <circle cx="8" cy="8" r="2"/>
    </symbol>
    <symbol id="cgs-alert" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
      <path d="M8 2.2L14 13H2z"/>
      <path d="M8 6.2v3.2M8 11.4h.01"/>
    </symbol>
    <symbol id="cgs-shield-check" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
      <path d="M8 1.8l5 2v4.1c0 3.1-2.1 5.1-5 6.3-2.9-1.2-5-3.2-5-6.3V3.8z"/>
      <path d="M5.7 8.1l1.6 1.6 3.1-3.2"/>
    </symbol>
    <symbol id="cgs-compare" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
      <rect x="2" y="3" width="12" height="10" rx="1.5"/>
      <path d="M8 2v12"/>
    </symbol>
    <symbol id="cgs-explainer" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
      <path d="M1.8 11.2h2.2l1.6-6.2 2 8.2 2-5.4 1.6 3.4h3"/>
    </symbol>
    <symbol id="cgs-scatter" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">
      <path d="M2.5 2.5v11h11"/>
      <circle cx="5.6" cy="10.2" r="1.15" fill="currentColor" stroke="none"/>
      <circle cx="8.2" cy="8.1" r="1.15" fill="currentColor" stroke="none"/>
      <circle cx="10.4" cy="6.4" r="1.15" fill="currentColor" stroke="none"/>
      <circle cx="12.5" cy="4.2" r="1.15" fill="currentColor" stroke="none"/>
      <circle cx="6.8" cy="6.2" r="0.95" fill="currentColor" stroke="none" opacity="0.65"/>
    </symbol>
    <symbol id="cgs-history-tree" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round">
      <path d="M8 13.5V3.5"/>
      <path d="M8 9.2L4.2 5.4"/>
      <path d="M8 6.8L12.1 3.6"/>
      <circle cx="8" cy="13.2" r="1.45" fill="currentColor" stroke="none"/>
      <circle cx="8" cy="3.1" r="1.15" fill="currentColor" stroke="none"/>
      <circle cx="3.9" cy="5.1" r="1.15" fill="currentColor" stroke="none"/>
      <circle cx="12.3" cy="3.4" r="1.15" fill="currentColor" stroke="none"/>
    </symbol>
    <symbol id="cgs-ifu-cube" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">
      <path d="M8 1.8L13.6 4.8v6.4L8 14.2 2.4 11.2V4.8z"/>
      <path d="M8 7.8v6.4M2.4 4.8L8 7.8l5.6-3"/>
      <path d="M4.6 9.3L8 11.1l3.4-1.8" opacity="0.72"/>
    </symbol>
    <symbol id="cgs-morph-web" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">
      <ellipse cx="8" cy="8" rx="6" ry="3.3" transform="rotate(-26 8 8)"/>
      <circle cx="8" cy="8" r="1.5" fill="currentColor" stroke="none"/>
      <path d="M2.2 3.2L6.6 6.8M13.8 12.8L9.4 9.2M13.4 2.8L9.4 6.6"/>
      <circle cx="2.2" cy="3.2" r="1" fill="currentColor" stroke="none"/>
      <circle cx="13.4" cy="2.8" r="1" fill="currentColor" stroke="none"/>
      <circle cx="13.8" cy="12.8" r="1" fill="currentColor" stroke="none"/>
    </symbol>
    <symbol id="cgs-shockwave" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round">
      <path d="M3.2 2.4C7.4 3.4 9.6 5.5 9.6 8s-2.2 4.6-6.4 5.6"/>
      <path d="M6.4 4.2C9.2 5 11.2 6.3 11.2 8s-2 3-4.8 3.8"/>
      <circle cx="12.6" cy="8" r="1.5" fill="currentColor" stroke="none"/>
      <path d="M2.2 8h3.4"/>
    </symbol>
    <symbol id="cgs-timeseries" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round">
      <rect x="1.8" y="2.6" width="12.4" height="8.6" rx="1.6"/>
      <path d="M6.6 5.1L10.3 6.9L6.6 8.7Z" fill="currentColor" stroke="none"/>
      <path d="M2.4 13.6h11.2"/>
      <circle cx="6.2" cy="13.6" r="1.2" fill="currentColor" stroke="none"/>
    </symbol>
    <symbol id="cgs-radio-dish" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round">
      <path d="M3.2 4.2a6.4 6.4 0 0 0 8.6 8.6L3.2 4.2z"/>
      <path d="M7.5 8.5l3.2-3.2"/>
      <path d="M4.2 14h5.4M6.8 11.4V14"/>
      <path d="M9.6 2.6a3.8 3.8 0 0 1 3.8 3.8" opacity="0.82"/>
      <path d="M10.4 4.5a1.9 1.9 0 0 1 1.9 1.9" opacity="0.9"/>
    </symbol>
    <symbol id="cgs-mhd-field" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">
      <path d="M8 2v12"/>
      <path d="M8 3.2C4.2 3.2 2.2 5.4 2.2 8s2 4.8 5.8 4.8"/>
      <path d="M8 3.2C11.8 3.2 13.8 5.4 13.8 8s-2 4.8-5.8 4.8"/>
      <path d="M8 5.4c-2 0-3.2 1.1-3.2 2.6S6 10.6 8 10.6"/>
      <path d="M8 5.4c2 0 3.2 1.1 3.2 2.6S10 10.6 8 10.6"/>
      <circle cx="8" cy="8" r="1.2" fill="currentColor" stroke="none"/>
    </symbol>
    <symbol id="cgs-jwst-prism" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">
      <polygon points="8,1.8 13.4,4.9 13.4,11.1 8,14.2 2.6,11.1 2.6,4.9"/>
      <polygon points="8,4.6 10.9,6.3 10.9,9.7 8,11.4 5.1,9.7 5.1,6.3" opacity="0.72"/>
      <circle cx="8" cy="8" r="1.2" fill="currentColor" stroke="none"/>
    </symbol>
    <symbol id="cgs-server-cluster" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round">
      <rect x="2" y="2.2" width="12" height="4.4" rx="1.2"/>
      <rect x="2" y="9.4" width="12" height="4.4" rx="1.2"/>
      <circle cx="4.6" cy="4.4" r="0.8" fill="currentColor" stroke="none"/>
      <circle cx="4.6" cy="11.6" r="0.8" fill="currentColor" stroke="none"/>
      <path d="M7.4 4.4h4.4M7.4 11.6h4.4"/>
      <path d="M8 6.6v2.8"/>
    </symbol>
    <symbol id="cgs-fullscreen" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
      <path d="M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10"/>
    </symbol>
    <symbol id="cgs-exit-fullscreen" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
      <path d="M6 2.5V6H2.5M13.5 6H10V2.5M10 13.5V10h3.5M2.5 10H6v3.5"/>
    </symbol>
    <symbol id="cgs-settings" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
      <path d="M8.15 1.33h-.29a1.33 1.33 0 0 0-1.33 1.33v.12a1.33 1.33 0 0 1-.67 1.15l-.29.17a1.33 1.33 0 0 1-1.33 0l-.1-.05a1.33 1.33 0 0 0-1.82.49l-.15.25a1.33 1.33 0 0 0 .49 1.82l.1.07a1.33 1.33 0 0 1 .67 1.15v.34a1.33 1.33 0 0 1-.67 1.16l-.1.06a1.33 1.33 0 0 0-.49 1.82l.15.25a1.33 1.33 0 0 0 1.82.49l.1-.05a1.33 1.33 0 0 1 1.33 0l.29.17a1.33 1.33 0 0 1 .67 1.15v.12a1.33 1.33 0 0 0 1.33 1.33h.29a1.33 1.33 0 0 0 1.33-1.33v-.12a1.33 1.33 0 0 1 .67-1.15l.29-.17a1.33 1.33 0 0 1 1.33 0l.1.05a1.33 1.33 0 0 0 1.82-.49l.15-.26a1.33 1.33 0 0 0-.49-1.82l-.1-.05a1.33 1.33 0 0 1-.67-1.16v-.33a1.33 1.33 0 0 1 .67-1.16l.1-.06a1.33 1.33 0 0 0 .49-1.82l-.15-.25a1.33 1.33 0 0 0-1.82-.49l-.1.05a1.33 1.33 0 0 1-1.33 0l-.29-.17a1.33 1.33 0 0 1-.67-1.15v-.12a1.33 1.33 0 0 0-1.33-1.33z"/>
      <circle cx="8" cy="8" r="2"/>
    </symbol>
    <symbol id="cgs-eye" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
      <path d="M1.6 8s2.4-4 6.4-4 6.4 4 6.4 4-2.4 4-6.4 4-6.4-4-6.4-4z"/>
      <circle cx="8" cy="8" r="2"/>
    </symbol>
    <symbol id="cgs-eye-off" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
      <path d="M2.2 2.2l11.6 11.6"/>
      <path d="M6.5 6.6a2 2 0 0 0 2.9 2.9"/>
      <path d="M4.2 4.3C2.6 5.4 1.6 8 1.6 8s2.4 4 6.4 4c1.3 0 2.4-.3 3.4-.9"/>
      <path d="M6.6 4.2A7 7 0 0 1 8 4c4 0 6.4 4 6.4 4s-.7 1.2-1.9 2.3"/>
    </symbol>
    <symbol id="cgs-terminal" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
      <rect x="1.8" y="2.4" width="12.4" height="11.2" rx="1.8"/>
      <path d="M4.4 6.2L6.8 8.2L4.4 10.2"/>
      <path d="M8.2 10.2h3.4"/>
    </symbol>
  </defs>
</svg>
`;

/** Mount the single-copy SVG <symbol> sprite into document.body (idempotent). */
export function mountIconSprite(): void {
  if (typeof document === 'undefined' || !document.body) return;
  if (typeof document.getElementById === 'function' && document.getElementById(SPRITE_ID)) return;
  if (typeof document.createElement !== 'function' || typeof document.body.insertBefore !== 'function') return;
  const host = document.createElement('div');
  host.innerHTML = SPRITE_MARKUP.trim();
  const svg = host.firstElementChild;
  if (svg) {
    document.body.insertBefore(svg, document.body.firstChild ?? null);
  }
}

/** Render a crisp 16x16 sprite reference `<svg><use href="#cgs-..."/></svg>`. */
export function iconSvg(name: IconName, size = 14, extraClass = ''): string {
  if (!isValidIconName(name)) return '';
  mountIconSprite();
  const safeSize = normalizeIconSize(size);
  const cls = sanitizeIconClasses(extraClass);
  return `<svg class="${cls}" width="${safeSize}" height="${safeSize}" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><use href="#cgs-${name}"></use></svg>`;
}
