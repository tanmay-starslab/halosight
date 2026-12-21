/**
 * Lightweight entry subset of the Pack I2 glossy prismatic-glass control icons
 * used by SpectraPane and StatusBar at initial boot.
 *
 * The full 29-icon Pack I2 registry lives in `renderGlassIcons.ts` and is
 * code-split into the lazy `glass-icons-lazy` chunk.
 */

export type CoreControlGlassIconName =
  | 'map-pv-slit'
  | 'map-sightline'
  | 'spec-lsf'
  | 'spec-voigt'
  | 'spec-frame-rest';

export interface GlassPalette {
  baseTop: string;
  baseMid: string;
  baseBot: string;
  glowCore: string;
  glowMid: string;
  rimLight: string;
  rimAccent: string;
}

export const RENDER_GLASS_PALETTES = {
  sapphire: {
    baseTop: '#1e3a6e',
    baseMid: '#101d3b',
    baseBot: '#091124',
    glowCore: '#38bdf8',
    glowMid: '#2563eb',
    rimLight: '#bae6fd',
    rimAccent: '#38bdf8',
  },
  cyanTeal: {
    baseTop: '#16455d',
    baseMid: '#0d2236',
    baseBot: '#081322',
    glowCore: '#22d3ee',
    glowMid: '#0ea5e9',
    rimLight: '#a5f3fc',
    rimAccent: '#2dd4bf',
  },
  amberGold: {
    baseTop: '#4c2f18',
    baseMid: '#241712',
    baseBot: '#130c14',
    glowCore: '#fbbf24',
    glowMid: '#f97316',
    rimLight: '#fde68a',
    rimAccent: '#f59e0b',
  },
  prismViolet: {
    baseTop: '#36205c',
    baseMid: '#1b1335',
    baseBot: '#0d0a1f',
    glowCore: '#c084fc',
    glowMid: '#6366f1',
    rimLight: '#e9d5ff',
    rimAccent: '#38bdf8',
  },
  emeraldSync: {
    baseTop: '#14443f',
    baseMid: '#0d2429',
    baseBot: '#07141b',
    glowCore: '#34d399',
    glowMid: '#06b6d4',
    rimLight: '#a7f3d0',
    rimAccent: '#22d3ee',
  },
  roseNebula: {
    baseTop: '#4a1f43',
    baseMid: '#22122d',
    baseBot: '#110a1d',
    glowCore: '#f472b6',
    glowMid: '#a855f7',
    rimLight: '#fbcfe8',
    rimAccent: '#fbbf24',
  },
} as const satisfies Record<string, GlassPalette>;

export function buildRenderGlassIcon(
  name: string,
  palette: GlassPalette,
  extraDefs: string,
  glyphBody: string,
): string {
  const id = (suffix: string): string => `hsr-${name}-${suffix}`;
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="24" height="24" class="hs-glass-icon hs-render-glass-icon" data-icon="${name}" aria-hidden="true" focusable="false">`,
    '<defs>',
    `<linearGradient id="${id('bg')}" x1="0.1" y1="0" x2="0.9" y2="1">`,
    `<stop offset="0%" stop-color="${palette.baseTop}"/>`,
    `<stop offset="52%" stop-color="${palette.baseMid}"/>`,
    `<stop offset="100%" stop-color="${palette.baseBot}"/>`,
    '</linearGradient>',
    `<radialGradient id="${id('glow')}" cx="0.5" cy="0.58" r="0.56">`,
    `<stop offset="0%" stop-color="${palette.glowCore}" stop-opacity="0.52"/>`,
    `<stop offset="55%" stop-color="${palette.glowMid}" stop-opacity="0.22"/>`,
    `<stop offset="100%" stop-color="${palette.baseBot}" stop-opacity="0"/>`,
    '</radialGradient>',
    `<linearGradient id="${id('spec')}" x1="0.5" y1="0" x2="0.5" y2="1">`,
    '<stop offset="0%" stop-color="#ffffff" stop-opacity="0.62"/>',
    '<stop offset="46%" stop-color="#ffffff" stop-opacity="0.16"/>',
    '<stop offset="100%" stop-color="#ffffff" stop-opacity="0"/>',
    '</linearGradient>',
    `<linearGradient id="${id('rim')}" x1="0.15" y1="0" x2="0.85" y2="1">`,
    `<stop offset="0%" stop-color="${palette.rimLight}" stop-opacity="0.85"/>`,
    '<stop offset="42%" stop-color="#ffffff" stop-opacity="0.22"/>',
    `<stop offset="100%" stop-color="${palette.rimAccent}" stop-opacity="0.68"/>`,
    '</linearGradient>',
    `<clipPath id="${id('clip')}"><rect x="0" y="0" width="32" height="32" rx="8.3"/></clipPath>`,
    extraDefs,
    '</defs>',
    `<g clip-path="url(#${id('clip')})">`,
    `<rect class="hs-glass-base" x="0" y="0" width="32" height="32" rx="8.3" fill="url(#${id('bg')})"/>`,
    `<circle cx="16" cy="18.5" r="15.5" fill="url(#${id('glow')})"/>`,
    `<g data-glass-layer="glyph">${glyphBody}</g>`,
    `<path class="hs-glass-sheen" data-glass-layer="specular" d="M0.8 8.4C0.8 3.6 4.4 0.8 9.0 0.8H23.0C27.6 0.8 31.2 3.6 31.2 8.4V10.6C26.6 13.4 21.6 14.6 16 14.6C10.4 14.6 5.4 13.4 0.8 10.6Z" fill="url(#${id('spec')})"/>`,
    '<path class="hs-glass-sheen" d="M6.0 1.85H26.0" stroke="#ffffff" stroke-opacity="0.58" stroke-width="0.85" stroke-linecap="round"/>',
    '</g>',
    `<rect class="hs-glass-rim" x="0.55" y="0.55" width="30.9" height="30.9" rx="7.8" fill="none" stroke="url(#${id('rim')})" stroke-width="1.05"/>`,
    '</svg>',
  ].join('');
}

export const CORE_CONTROL_GLASS_ICONS: Readonly<Record<CoreControlGlassIconName, string>> = {
  'map-pv-slit': buildRenderGlassIcon(
    'map-pv-slit',
    RENDER_GLASS_PALETTES.amberGold,
    [
      '<linearGradient id="hsr-map-pv-slit-beam" x1="0" y1="1" x2="1" y2="0">',
      '<stop offset="0%" stop-color="#f97316"/>',
      '<stop offset="50%" stop-color="#fef08a"/>',
      '<stop offset="100%" stop-color="#38bdf8"/>',
      '</linearGradient>',
    ].join(''),
    [
      '<ellipse cx="16" cy="16.2" rx="8.6" ry="5.4" transform="rotate(-32 16 16.2)" fill="#38bdf8" fill-opacity="0.24" stroke="#7dd3fc" stroke-opacity="0.52" stroke-width="0.9"/>',
      '<line x1="7.4" y1="24.2" x2="24.6" y2="8.2" stroke="url(#hsr-map-pv-slit-beam)" stroke-width="2.4" stroke-linecap="round"/>',
      '<line x1="7.4" y1="24.2" x2="24.6" y2="8.2" stroke="#ffffff" stroke-opacity="0.82" stroke-width="0.8" stroke-linecap="round" stroke-dasharray="2.5 2"/>',
      '<circle cx="8.6" cy="23.1" r="1.6" fill="#fbbf24" stroke="#ffffff" stroke-width="0.65"/>',
      '<circle cx="23.4" cy="9.3" r="1.6" fill="#67e8f9" stroke="#ffffff" stroke-width="0.65"/>',
    ].join(''),
  ),

  'map-sightline': buildRenderGlassIcon(
    'map-sightline',
    RENDER_GLASS_PALETTES.cyanTeal,
    [
      '<radialGradient id="hsr-map-sightline-halo" cx="0.5" cy="0.5" r="0.5">',
      '<stop offset="0%" stop-color="#c084fc" stop-opacity="0.68"/>',
      '<stop offset="65%" stop-color="#38bdf8" stop-opacity="0.28"/>',
      '<stop offset="100%" stop-color="#38bdf8" stop-opacity="0"/>',
      '</radialGradient>',
      '<linearGradient id="hsr-map-sightline-ray" x1="0" y1="0" x2="1" y2="1">',
      '<stop offset="0%" stop-color="#fde68a"/>',
      '<stop offset="45%" stop-color="#ffffff"/>',
      '<stop offset="100%" stop-color="#22d3ee"/>',
      '</linearGradient>',
    ].join(''),
    [
      '<circle cx="17.2" cy="17.2" r="8.2" fill="url(#hsr-map-sightline-halo)" stroke="#a5f3fc" stroke-opacity="0.5" stroke-width="0.9"/>',
      '<circle cx="17.2" cy="17.2" r="3.6" fill="none" stroke="#e9d5ff" stroke-opacity="0.72" stroke-width="0.85"/>',
      '<line x1="6.2" y1="8.4" x2="25.6" y2="23.8" stroke="url(#hsr-map-sightline-ray)" stroke-width="1.9" stroke-linecap="round"/>',
      '<path d="M7.2 6.2L7.9 8.1L9.8 8.8L7.9 9.5L7.2 11.4L6.5 9.5L4.6 8.8L6.5 8.1Z" fill="#fef08a"/>',
      '<circle cx="14.2" cy="14.8" r="1.45" fill="#67e8f9" stroke="#ffffff" stroke-width="0.6"/>',
      '<circle cx="19.6" cy="19.1" r="1.45" fill="#f472b6" stroke="#ffffff" stroke-width="0.6"/>',
    ].join(''),
  ),

  'spec-lsf': buildRenderGlassIcon(
    'spec-lsf',
    RENDER_GLASS_PALETTES.sapphire,
    [
      '<linearGradient id="hsr-spec-lsf-fill" x1="0.5" y1="0" x2="0.5" y2="1">',
      '<stop offset="0%" stop-color="#67e8f9" stop-opacity="0.82"/>',
      '<stop offset="100%" stop-color="#38bdf8" stop-opacity="0.08"/>',
      '</linearGradient>',
    ].join(''),
    [
      '<path d="M5.6 23.2C9.8 23.2 11.8 8.4 16 8.4C20.2 8.4 22.2 23.2 26.4 23.2Z" fill="url(#hsr-spec-lsf-fill)"/>',
      '<path d="M5.6 23.2C9.8 23.2 11.8 8.4 16 8.4C20.2 8.4 22.2 23.2 26.4 23.2" fill="none" stroke="#e0f2fe" stroke-width="1.65" stroke-linecap="round"/>',
      '<line x1="11.2" y1="15.8" x2="20.8" y2="15.8" stroke="#fde68a" stroke-width="1.35" stroke-linecap="round"/>',
      '<circle cx="11.2" cy="15.8" r="1.25" fill="#fde68a"/>',
      '<circle cx="20.8" cy="15.8" r="1.25" fill="#fde68a"/>',
    ].join(''),
  ),

  'spec-voigt': buildRenderGlassIcon(
    'spec-voigt',
    RENDER_GLASS_PALETTES.emeraldSync,
    [
      '<linearGradient id="hsr-spec-voigt-trough" x1="0.5" y1="0" x2="0.5" y2="1">',
      '<stop offset="0%" stop-color="#34d399" stop-opacity="0.1"/>',
      '<stop offset="100%" stop-color="#fbbf24" stop-opacity="0.62"/>',
      '</linearGradient>',
    ].join(''),
    [
      '<line x1="5.6" y1="10.4" x2="26.4" y2="10.4" stroke="#a7f3d0" stroke-opacity="0.6" stroke-width="1" stroke-dasharray="2 1.8"/>',
      '<path d="M5.6 10.6C9.6 10.8 11.8 12.2 13.4 18.4C14.6 23.2 17.4 23.2 18.6 18.4C20.2 12.2 22.4 10.8 26.4 10.6Z" fill="url(#hsr-spec-voigt-trough)"/>',
      '<path d="M5.6 10.6C9.6 10.8 11.8 12.2 13.4 18.4C14.6 23.2 17.4 23.2 18.6 18.4C20.2 12.2 22.4 10.8 26.4 10.6" fill="none" stroke="#fde68a" stroke-width="1.75" stroke-linecap="round"/>',
      '<line x1="16" y1="8.8" x2="16" y2="24.2" stroke="#6ee7b7" stroke-opacity="0.85" stroke-width="1" stroke-linecap="round"/>',
      '<circle cx="16" cy="22.1" r="1.45" fill="#ffffff"/>',
    ].join(''),
  ),

  'spec-frame-rest': buildRenderGlassIcon(
    'spec-frame-rest',
    RENDER_GLASS_PALETTES.prismViolet,
    [
      '<linearGradient id="hsr-spec-frame-rest-line" x1="0.5" y1="0" x2="0.5" y2="1">',
      '<stop offset="0%" stop-color="#fde68a"/>',
      '<stop offset="100%" stop-color="#f472b6"/>',
      '</linearGradient>',
    ].join(''),
    [
      '<line x1="12.2" y1="7.4" x2="12.2" y2="24.6" stroke="url(#hsr-spec-frame-rest-line)" stroke-width="2" stroke-linecap="round"/>',
      '<circle cx="12.2" cy="9.2" r="1.75" fill="#fef08a"/>',
      '<line x1="22.8" y1="8.8" x2="22.8" y2="23.4" stroke="#7dd3fc" stroke-opacity="0.65" stroke-width="1.4" stroke-dasharray="2.2 1.8" stroke-linecap="round"/>',
      '<path d="M14.8 16.2H20.4M18.2 13.8L20.6 16.2L18.2 18.6" fill="none" stroke="#e0f2fe" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>',
    ].join(''),
  ),
};

let glassIconInstanceCounter = 0;

export function scopeControlGlassIconSvg(
  name: string,
  baseSvg: string,
  size = 16,
  className = '',
): string {
  const px = Number.isFinite(size) ? Math.max(10, Math.round(size)) : 16;
  const instanceId = ++glassIconInstanceCounter;
  const idPrefix = `hsr-${name}-`;
  const scopedPrefix = `hsr-${name}-i${instanceId}-`;
  let out = baseSvg
    .replace('width="24" height="24"', `width="${px}" height="${px}"`)
    .replaceAll(`id="${idPrefix}`, `id="${scopedPrefix}`)
    .replaceAll(`url(#${idPrefix}`, `url(#${scopedPrefix}`);
  const trimmed = className.trim();
  if (trimmed.length > 0) {
    const safeClass = trimmed
      .replace(/[^A-Za-z0-9_\-\s]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (safeClass.length > 0) {
      out = out.replace(
        'class="hs-glass-icon hs-render-glass-icon"',
        `class="hs-glass-icon hs-render-glass-icon ${safeClass}"`,
      );
    }
  }
  return out;
}

export function renderCoreControlGlassIcon(
  name: CoreControlGlassIconName,
  size = 16,
  className = '',
): string {
  if (!Object.prototype.hasOwnProperty.call(CORE_CONTROL_GLASS_ICONS, name)) return '';
  return scopeControlGlassIconSvg(name, CORE_CONTROL_GLASS_ICONS[name], size, className);
}
