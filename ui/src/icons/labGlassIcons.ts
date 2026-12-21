/**
 * HaloSight Glossy Prismatic-Glass Icon System — Pack I4 (All 68 Science Labs).
 *
 * Every icon renders a jewel-like, sculpted rounded-glass squircle with:
 *   - Multi-stop deep cosmic jewel base gradient (`hslab-<id>-bg`)
 *   - Backlit internal nebula glow (`hslab-<id>-glow`)
 *   - Bespoke astrophysical foreground artwork telling the physical story of each lab
 *   - Top specular liquid-glass dome + hairline rim glint (`hslab-<id>-spec`, `hslab-<id>-rim`)
 *   - Globally unique `<defs>` IDs prefixed `hslab-<id>-...` so all 68 labs render
 *     simultaneously in LabsHubModal and StudioWorkspace with zero SVG ID collisions.
 */

interface LabGlassPalette {
  /** Base squircle top-left stop */
  readonly bgTop: string;
  /** Base squircle mid stop */
  readonly bgMid: string;
  /** Base squircle bottom-right stop */
  readonly bgBot: string;
  /** Internal backlit nebula glow color */
  readonly glow: string;
  /** Prismatic rim top-left highlight */
  readonly rimStart: string;
  /** Prismatic rim mid chromatic accent */
  readonly rimMid: string;
  /** Prismatic rim bottom-right chromatic accent */
  readonly rimEnd: string;
  /** Primary foreground gradient start */
  readonly fg1Start: string;
  /** Primary foreground gradient mid */
  readonly fg1Mid: string;
  /** Primary foreground gradient end */
  readonly fg1End: string;
  /** Secondary foreground gradient start */
  readonly fg2Start: string;
  /** Secondary foreground gradient end */
  readonly fg2End: string;
}

interface LabGlassSpec {
  readonly palette: LabGlassPalette;
  readonly renderArtwork: (p: string) => string;
}

function buildGlassLabSvg(id: string, spec: LabGlassSpec, size = 28, scope?: string): string {
  const safeScope = scope ? scope.replace(/[^a-zA-Z0-9_-]/g, '') : '';
  const p = safeScope ? `hslab-${id}-${safeScope}` : `hslab-${id}`;
  const { palette } = spec;
  const artwork = spec.renderArtwork(p);

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" width="${size}" height="${size}" class="hs-lab-glass-icon" data-lab-icon="${id}" aria-hidden="true" focusable="false">`,
    `<defs>`,
    `<linearGradient id="${p}-bg" x1="4" y1="2" x2="44" y2="46" gradientUnits="userSpaceOnUse">`,
    `<stop offset="0%" stop-color="${palette.bgTop}"/>`,
    `<stop offset="52%" stop-color="${palette.bgMid}"/>`,
    `<stop offset="100%" stop-color="${palette.bgBot}"/>`,
    `</linearGradient>`,
    `<radialGradient id="${p}-glow" cx="24" cy="24" r="20" gradientUnits="userSpaceOnUse">`,
    `<stop offset="0%" stop-color="${palette.glow}" stop-opacity="0.52"/>`,
    `<stop offset="55%" stop-color="${palette.glow}" stop-opacity="0.16"/>`,
    `<stop offset="100%" stop-color="${palette.bgBot}" stop-opacity="0"/>`,
    `</radialGradient>`,
    `<linearGradient id="${p}-rim" x1="6" y1="2" x2="42" y2="46" gradientUnits="userSpaceOnUse">`,
    `<stop offset="0%" stop-color="${palette.rimStart}" stop-opacity="0.95"/>`,
    `<stop offset="48%" stop-color="${palette.rimMid}" stop-opacity="0.65"/>`,
    `<stop offset="100%" stop-color="${palette.rimEnd}" stop-opacity="0.88"/>`,
    `</linearGradient>`,
    `<linearGradient id="${p}-spec" x1="24" y1="3" x2="24" y2="23" gradientUnits="userSpaceOnUse">`,
    `<stop offset="0%" stop-color="#ffffff" stop-opacity="0.46"/>`,
    `<stop offset="42%" stop-color="#ffffff" stop-opacity="0.14"/>`,
    `<stop offset="100%" stop-color="#ffffff" stop-opacity="0"/>`,
    `</linearGradient>`,
    `<linearGradient id="${p}-fg1" x1="8" y1="8" x2="40" y2="40" gradientUnits="userSpaceOnUse">`,
    `<stop offset="0%" stop-color="${palette.fg1Start}"/>`,
    `<stop offset="50%" stop-color="${palette.fg1Mid}"/>`,
    `<stop offset="100%" stop-color="${palette.fg1End}"/>`,
    `</linearGradient>`,
    `<linearGradient id="${p}-fg2" x1="8" y1="40" x2="40" y2="8" gradientUnits="userSpaceOnUse">`,
    `<stop offset="0%" stop-color="${palette.fg2Start}"/>`,
    `<stop offset="100%" stop-color="${palette.fg2End}"/>`,
    `</linearGradient>`,
    `<clipPath id="${p}-clip"><rect x="0" y="0" width="48" height="48" rx="12.5"/></clipPath>`,
    `</defs>`,
    `<rect class="hs-glass-base" x="0" y="0" width="48" height="48" rx="12.5" fill="url(#${p}-bg)"/>`,
    `<g clip-path="url(#${p}-clip)">`,
    `<rect x="0" y="0" width="48" height="48" fill="url(#${p}-glow)"/>`,
    `<path class="hs-glass-sheen" d="M2 11.5C2 5.2 6.0 1.8 12.2 1.8H35.8C42.0 1.8 46 5.2 46 11.5V16.6C37.2 21.4 10.8 21.4 2 16.6Z" fill="url(#${p}-spec)"/>`,
    artwork,
    `<path d="M11 45.2Q24 43.2 37 45.2" fill="none" stroke="${palette.rimEnd}" stroke-opacity="0.45" stroke-width="1.1" stroke-linecap="round"/>`,
    `</g>`,
    `<rect class="hs-glass-rim" x="0.7" y="0.7" width="46.6" height="46.6" rx="11.8" fill="none" stroke="url(#${p}-rim)" stroke-width="1.35"/>`,
    `<path class="hs-glass-sheen" d="M12 2.2H36" stroke="#ffffff" stroke-opacity="0.72" stroke-width="1.15" stroke-linecap="round"/>`,
    `</svg>`,
  ].join('');
}

// Shared curated prismatic jewel palettes tuned for dark + light theme contrast
const PAL_SAPPHIRE: LabGlassPalette = {
  bgTop: '#162850',
  bgMid: '#0c1836',
  bgBot: '#070d20',
  glow: '#38bdf8',
  rimStart: '#e0f2fe',
  rimMid: '#38bdf8',
  rimEnd: '#818cf8',
  fg1Start: '#7dd3fc',
  fg1Mid: '#38bdf8',
  fg1End: '#c084fc',
  fg2Start: '#fbbf24',
  fg2End: '#fde68a',
};

const PAL_PRISM_CYAN: LabGlassPalette = {
  bgTop: '#11304d',
  bgMid: '#0a1d35',
  bgBot: '#061020',
  glow: '#22d3ee',
  rimStart: '#ecfeff',
  rimMid: '#22d3ee',
  rimEnd: '#6366f1',
  fg1Start: '#67e8f9',
  fg1Mid: '#38bdf8',
  fg1End: '#34d399',
  fg2Start: '#f472b6',
  fg2End: '#fbbf24',
};

const PAL_NEBULA_PLUM: LabGlassPalette = {
  bgTop: '#2d184a',
  bgMid: '#1a0f33',
  bgBot: '#0d071d',
  glow: '#c084fc',
  rimStart: '#f5d0fe',
  rimMid: '#a855f7',
  rimEnd: '#38bdf8',
  fg1Start: '#f0abfc',
  fg1Mid: '#c084fc',
  fg1End: '#60a5fa',
  fg2Start: '#fbbf24',
  fg2End: '#fb7185',
};

const PAL_SOLAR_AMBER: LabGlassPalette = {
  bgTop: '#3b2114',
  bgMid: '#23130d',
  bgBot: '#120906',
  glow: '#f59e0b',
  rimStart: '#fef3c7',
  rimMid: '#f59e0b',
  rimEnd: '#ec4899',
  fg1Start: '#fde68a',
  fg1Mid: '#fbbf24',
  fg1End: '#fb7185',
  fg2Start: '#38bdf8',
  fg2End: '#a78bfa',
};

const PAL_CRIMSON_PLASMA: LabGlassPalette = {
  bgTop: '#3e1227',
  bgMid: '#240b1b',
  bgBot: '#120610',
  glow: '#f43f5e',
  rimStart: '#ffe4e6',
  rimMid: '#fb7185',
  rimEnd: '#f59e0b',
  fg1Start: '#fda4af',
  fg1Mid: '#fb7185',
  fg1End: '#fbbf24',
  fg2Start: '#38bdf8',
  fg2End: '#e879f9',
};

const PAL_EMERALD_COSMO: LabGlassPalette = {
  bgTop: '#0f3335',
  bgMid: '#091f24',
  bgBot: '#051116',
  glow: '#10b981',
  rimStart: '#d1fae5',
  rimMid: '#34d399',
  rimEnd: '#38bdf8',
  fg1Start: '#6ee7b7',
  fg1Mid: '#2dd4bf',
  fg1End: '#38bdf8',
  fg2Start: '#fbbf24',
  fg2End: '#f472b6',
};

const PAL_VIOLET_ASTRO: LabGlassPalette = {
  bgTop: '#241b54',
  bgMid: '#151038',
  bgBot: '#0a0821',
  glow: '#818cf8',
  rimStart: '#e0e7ff',
  rimMid: '#818cf8',
  rimEnd: '#f472b6',
  fg1Start: '#a5b4fc',
  fg1Mid: '#818cf8',
  fg1End: '#38bdf8',
  fg2Start: '#fbbf24',
  fg2End: '#f472b6',
};

const PAL_TITANIUM_SLATE: LabGlassPalette = {
  bgTop: '#1d2d44',
  bgMid: '#111c2e',
  bgBot: '#080e1a',
  glow: '#60a5fa',
  rimStart: '#e2e8f0',
  rimMid: '#60a5fa',
  rimEnd: '#2dd4bf',
  fg1Start: '#93c5fd',
  fg1Mid: '#38bdf8',
  fg1End: '#2dd4bf',
  fg2Start: '#fcd34d',
  fg2End: '#f97316',
};

const LAB_GLASS_SPECS: Readonly<Record<string, LabGlassSpec>> = {
  // =========================================================================
  // 1. CGM & Spectroscopy (13 Science Labs)
  // =========================================================================

  'voigt-lab': {
    palette: PAL_SAPPHIRE,
    renderArtwork: (p) => `
      <line x1="8" y1="15" x2="40" y2="15" stroke="#ffffff" stroke-opacity="0.3" stroke-width="1" stroke-dasharray="2 2"/>
      <path d="M8 15C14 15 16.5 16 18.8 21.5C20.8 26.5 22.3 36.2 24 36.2C25.7 36.2 27.2 26.5 29.2 21.5C31.5 16 34 15 40 15" fill="url(#${p}-fg1)" fill-opacity="0.22" stroke="url(#${p}-fg1)" stroke-width="2.2" stroke-linecap="round"/>
      <path d="M13 15.5C17.2 16 19.8 19.5 21.4 27C22.4 31.6 23.2 35.5 24 35.5C24.8 35.5 25.6 31.6 26.6 27C28.2 19.5 30.8 16 35 15.5" fill="none" stroke="url(#${p}-fg2)" stroke-width="1.35" stroke-linecap="round"/>
      <line x1="24" y1="12" x2="24" y2="39" stroke="#fde68a" stroke-opacity="0.7" stroke-width="1" stroke-dasharray="1.5 2"/>
      <circle cx="24" cy="36.2" r="2.2" fill="#fde68a"/>
      <circle cx="19.5" cy="23.2" r="1.4" fill="#7dd3fc"/>
      <circle cx="28.5" cy="23.2" r="1.4" fill="#7dd3fc"/>
    `,
  },

  'upstream-spec-pipeline': {
    palette: PAL_PRISM_CYAN,
    renderArtwork: (p) => `
      <line x1="7" y1="16" x2="41" y2="16" stroke="#ffffff" stroke-opacity="0.34" stroke-width="1" stroke-dasharray="2 2"/>
      <path d="M7 16H13L16 29L19 16H25L28 33L31 16H41" fill="none" stroke="url(#${p}-fg1)" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/>
      <path d="M7 38H41" stroke="url(#${p}-fg2)" stroke-width="1.35" stroke-opacity="0.85" stroke-linecap="round"/>
      <circle cx="16" cy="29" r="1.9" fill="#fde68a"/>
      <circle cx="28" cy="33" r="1.9" fill="#34d399"/>
      <circle cx="11" cy="38" r="1.4" fill="#67e8f9"/>
      <circle cx="24" cy="38" r="1.4" fill="#67e8f9"/>
      <circle cx="37" cy="38" r="1.4" fill="#67e8f9"/>
    `,
  },

  'blind-finder': {
    palette: PAL_PRISM_CYAN,
    renderArtwork: (p) => `
      <path d="M7 22H12.5L15.2 32.5L18 22H25.5L28.2 30.5L31 22H41" fill="none" stroke="url(#${p}-fg1)" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/>
      <circle cx="15.2" cy="28" r="5.5" fill="none" stroke="url(#${p}-fg2)" stroke-width="1.3" stroke-dasharray="2.5 1.8"/>
      <circle cx="28.2" cy="27" r="4.8" fill="none" stroke="url(#${p}-fg2)" stroke-width="1.3" stroke-dasharray="2.5 1.8"/>
      <path d="M15.2 12V17M28.2 12V17M15.2 14.5H28.2" stroke="#fde68a" stroke-width="1.35" stroke-linecap="round"/>
      <circle cx="15.2" cy="32.5" r="1.8" fill="#fbbf24"/>
      <circle cx="28.2" cy="30.5" r="1.8" fill="#fbbf24"/>
      <circle cx="36.5" cy="14" r="1.2" fill="#e0f2fe"/>
    `,
  },

  'bayesian-lab': {
    palette: PAL_VIOLET_ASTRO,
    renderArtwork: (p) => `
      <path d="M11 11C15 11 17 7.5 20.5 7.5C24 7.5 26 11 31 11" fill="none" stroke="#7dd3fc" stroke-width="1.3" stroke-linecap="round" opacity="0.85"/>
      <path d="M37 16C37 20 40.5 22 40.5 25.5C40.5 29 37 31 37 35" fill="none" stroke="#f0abfc" stroke-width="1.3" stroke-linecap="round" opacity="0.85"/>
      <ellipse cx="22.5" cy="26.5" rx="11.5" ry="8.5" transform="rotate(-24 22.5 26.5)" fill="url(#${p}-fg1)" fill-opacity="0.18" stroke="url(#${p}-fg1)" stroke-width="1.3"/>
      <ellipse cx="22.5" cy="26.5" rx="7.2" ry="5.2" transform="rotate(-24 22.5 26.5)" fill="url(#${p}-fg1)" fill-opacity="0.32" stroke="#a5b4fc" stroke-width="1.35"/>
      <ellipse cx="22.5" cy="26.5" rx="3.4" ry="2.4" transform="rotate(-24 22.5 26.5)" fill="url(#${p}-fg2)" stroke="#fef3c7" stroke-width="1"/>
      <path d="M22.5 14V38M10 26.5H34" stroke="#ffffff" stroke-opacity="0.32" stroke-width="0.9" stroke-dasharray="1.8 2"/>
    `,
  },

  'ion-zoom': {
    palette: PAL_SAPPHIRE,
    renderArtwork: (p) => `
      <circle cx="21.5" cy="21.5" r="11.5" fill="#09152e" fill-opacity="0.7" stroke="url(#${p}-fg1)" stroke-width="2.1"/>
      <path d="M12.5 19.5H16.2L18.4 26.5L21.5 29.2L24.5 24.5L26.8 19.5H30.5" fill="none" stroke="url(#${p}-fg2)" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/>
      <line x1="21.5" y1="13" x2="21.5" y2="30" stroke="#7dd3fc" stroke-opacity="0.55" stroke-width="1" stroke-dasharray="1.5 1.5"/>
      <path d="M30.2 30.2L38.2 38.2" stroke="url(#${p}-fg1)" stroke-width="3.2" stroke-linecap="round"/>
      <path d="M30.2 30.2L38.2 38.2" stroke="#e0f2fe" stroke-opacity="0.55" stroke-width="1.1" stroke-linecap="round"/>
      <circle cx="21.5" cy="29.2" r="1.6" fill="#fde68a"/>
    `,
  },

  'lya-mcrt': {
    palette: PAL_NEBULA_PLUM,
    renderArtwork: (p) => `
      <circle cx="24" cy="24" r="11.5" fill="url(#${p}-fg1)" fill-opacity="0.2" stroke="url(#${p}-fg1)" stroke-width="1.2" stroke-dasharray="2.2 2"/>
      <polyline points="24,24 20,21 26,18.5 21.5,15.5 28.5,14 35.5,11" fill="none" stroke="url(#${p}-fg2)" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"/>
      <polyline points="24,24 27.5,27 22,30 27.5,33 13,36.5" fill="none" stroke="#7dd3fc" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>
      <circle cx="24" cy="24" r="3" fill="#fde68a"/>
      <circle cx="35.5" cy="11" r="2.2" fill="#fb7185"/>
      <circle cx="13" cy="36.5" r="2.2" fill="#38bdf8"/>
    `,
  },

  'multisim-compare': {
    palette: PAL_PRISM_CYAN,
    renderArtwork: (p) => `
      <path d="M9 36V12M9 36H39" stroke="#ffffff" stroke-opacity="0.35" stroke-width="1.2" stroke-linecap="round"/>
      <path d="M11 16C17 17 24 21 38 30" fill="none" stroke="url(#${p}-fg1)" stroke-width="2.1" stroke-linecap="round"/>
      <path d="M11 20C18 22 25 26 38 33.5" fill="none" stroke="url(#${p}-fg2)" stroke-width="2.1" stroke-linecap="round"/>
      <path d="M11 13.5C19 16.5 26 23 38 26.5" fill="none" stroke="#f472b6" stroke-width="1.9" stroke-linecap="round" stroke-dasharray="3 2"/>
      <circle cx="21" cy="20.4" r="1.9" fill="#38bdf8"/>
      <circle cx="26" cy="27.2" r="1.9" fill="#fbbf24"/>
      <circle cx="30" cy="23.5" r="1.9" fill="#f472b6"/>
    `,
  },

  'camels-suite': {
    palette: PAL_SOLAR_AMBER,
    renderArtwork: (p) => `
      <g stroke="url(#${p}-fg1)" stroke-opacity="0.55" stroke-width="1.15">
        <line x1="14" y1="14" x2="24" y2="14"/><line x1="24" y1="14" x2="34" y2="14"/>
        <line x1="14" y1="24" x2="24" y2="24"/><line x1="24" y1="24" x2="34" y2="24"/>
        <line x1="14" y1="34" x2="24" y2="34"/><line x1="24" y1="34" x2="34" y2="34"/>
        <line x1="14" y1="14" x2="14" y2="34"/><line x1="24" y1="14" x2="24" y2="34"/><line x1="34" y1="14" x2="34" y2="34"/>
      </g>
      <circle cx="14" cy="14" r="2.7" fill="#38bdf8"/>
      <circle cx="24" cy="14" r="2.4" fill="#a78bfa"/>
      <circle cx="34" cy="14" r="3" fill="#fbbf24"/>
      <circle cx="14" cy="24" r="2.3" fill="#67e8f9"/>
      <circle cx="24" cy="24" r="3.6" fill="url(#${p}-fg1)" stroke="#ffffff" stroke-width="1"/>
      <circle cx="34" cy="24" r="2.5" fill="#fb7185"/>
      <circle cx="14" cy="34" r="2.8" fill="#818cf8"/>
      <circle cx="24" cy="34" r="2.4" fill="#fbbf24"/>
      <circle cx="34" cy="34" r="2.8" fill="#f472b6"/>
    `,
  },

  'scaling-explorer': {
    palette: PAL_EMERALD_COSMO,
    renderArtwork: (p) => `
      <path d="M9 37V11M9 37H39" stroke="#ffffff" stroke-opacity="0.35" stroke-width="1.2" stroke-linecap="round"/>
      <polygon points="11,34 37,16 37,22 11,36.5" fill="url(#${p}-fg1)" fill-opacity="0.22"/>
      <line x1="11" y1="35" x2="37" y2="18.5" stroke="url(#${p}-fg1)" stroke-width="2.1" stroke-linecap="round"/>
      <circle cx="15" cy="31" r="2.1" fill="#fde68a"/>
      <circle cx="21" cy="29.5" r="2.1" fill="#6ee7b7"/>
      <circle cx="25.5" cy="23.5" r="2.3" fill="#38bdf8"/>
      <circle cx="31" cy="24" r="2" fill="#f472b6"/>
      <circle cx="34.5" cy="17.5" r="2.4" fill="#fde68a"/>
    `,
  },

  'ifu-viewer': {
    palette: PAL_VIOLET_ASTRO,
    renderArtwork: (p) => `
      <polygon points="12,17 26,11 38,16 24,22" fill="url(#${p}-fg1)" fill-opacity="0.38" stroke="#e0e7ff" stroke-width="1.2" stroke-linejoin="round"/>
      <polygon points="12,17 24,22 24,37 12,32" fill="#1e1b4b" fill-opacity="0.72" stroke="url(#${p}-fg1)" stroke-width="1.2" stroke-linejoin="round"/>
      <polygon points="24,22 38,16 38,31 24,37" fill="url(#${p}-fg2)" fill-opacity="0.25" stroke="url(#${p}-fg2)" stroke-width="1.2" stroke-linejoin="round"/>
      <line x1="28.5" y1="20.1" x2="28.5" y2="35.1" stroke="#38bdf8" stroke-width="1.2" stroke-opacity="0.8"/>
      <line x1="33.2" y1="18.1" x2="33.2" y2="33.1" stroke="#fbbf24" stroke-width="1.2" stroke-opacity="0.8"/>
      <ellipse cx="18" cy="26.5" rx="3.4" ry="2.2" transform="rotate(20 18 26.5)" fill="#fde68a"/>
    `,
  },

  'frb-tomography': {
    palette: PAL_PRISM_CYAN,
    renderArtwork: (p) => `
      <circle cx="19" cy="20" r="5" fill="#38bdf8" fill-opacity="0.18"/>
      <circle cx="29" cy="28" r="6" fill="#c084fc" fill-opacity="0.18"/>
      <path d="M12 11C13 21 18.5 31 37 36.5" fill="none" stroke="url(#${p}-fg1)" stroke-width="2.6" stroke-linecap="round"/>
      <path d="M12 11C13 21 18.5 31 37 36.5" fill="none" stroke="#ffffff" stroke-opacity="0.65" stroke-width="0.9" stroke-linecap="round"/>
      <circle cx="12.4" cy="12.5" r="2.4" fill="#fde68a"/>
      <path d="M15.5 21.5L21 19M21.5 29.5L26.5 26M29.5 34.5L33 30.5" stroke="#fbbf24" stroke-width="1.35" stroke-linecap="round"/>
    `,
  },

  'jwst-alma': {
    palette: PAL_SOLAR_AMBER,
    renderArtwork: (p) => `
      <polygon points="20,10 25,12.8 25,18.2 20,21 15,18.2 15,12.8" fill="url(#${p}-fg1)" stroke="#fef3c7" stroke-width="1"/>
      <polygon points="15,18.5 20,21.3 20,26.7 15,29.5 10,26.7 10,21.3" fill="url(#${p}-fg1)" fill-opacity="0.82" stroke="#fef3c7" stroke-width="0.9"/>
      <polygon points="25,18.5 30,21.3 30,26.7 25,29.5 20,26.7 20,21.3" fill="url(#${p}-fg1)" fill-opacity="0.9" stroke="#fef3c7" stroke-width="0.9"/>
      <path d="M23 36C27 31 33 31 38 35" fill="none" stroke="url(#${p}-fg2)" stroke-width="2.1" stroke-linecap="round"/>
      <path d="M27 29.5C30 27.2 34 27.2 37.5 29.5" fill="none" stroke="#38bdf8" stroke-width="1.4" stroke-linecap="round"/>
      <circle cx="31.5" cy="34.5" r="1.7" fill="#e0f2fe"/>
    `,
  },

  'jwst-nebular': {
    palette: PAL_NEBULA_PLUM,
    renderArtwork: (p) => `
      <path d="M10 37V11M10 37H38" stroke="#ffffff" stroke-opacity="0.35" stroke-width="1.2" stroke-linecap="round"/>
      <path d="M11 16C18.5 16.5 24 22.5 26.5 36.5" fill="none" stroke="url(#${p}-fg2)" stroke-width="1.9" stroke-linecap="round"/>
      <circle cx="15" cy="27" r="2.2" fill="#38bdf8"/>
      <circle cx="19" cy="31" r="2.4" fill="#22d3ee"/>
      <circle cx="17.5" cy="23" r="1.8" fill="#67e8f9"/>
      <circle cx="29" cy="18" r="2.5" fill="url(#${p}-fg1)"/>
      <circle cx="33.5" cy="22" r="2.2" fill="#fb7185"/>
      <circle cx="31.5" cy="14" r="1.8" fill="#f0abfc"/>
    `,
  },

  'spectrum-explainer': {
    palette: PAL_SAPPHIRE,
    renderArtwork: (p) => `
      <line x1="7" y1="24" x2="18" y2="24" stroke="#ffffff" stroke-width="2.2" stroke-linecap="round"/>
      <circle cx="22.5" cy="24" r="6.5" fill="url(#${p}-fg1)" fill-opacity="0.35" stroke="#bae6fd" stroke-width="1.3"/>
      <path d="M29 20L40 15" stroke="#38bdf8" stroke-width="2" stroke-linecap="round"/>
      <path d="M29 24L40 24" stroke="#34d399" stroke-width="2" stroke-linecap="round"/>
      <path d="M29 28L40 33" stroke="#fbbf24" stroke-width="2" stroke-linecap="round"/>
      <line x1="34.5" y1="16.2" x2="34.5" y2="31.8" stroke="#070d20" stroke-width="1.6"/>
      <circle cx="22.5" cy="24" r="2.1" fill="#fde68a"/>
    `,
  },

  // =========================================================================
  // 2. Galaxy, ISM & Stars (16 Science Labs)
  // =========================================================================

  'outflows-lab': {
    palette: PAL_CRIMSON_PLASMA,
    renderArtwork: (p) => `
      <path d="M21 22L14 10H34L27 22Z" fill="url(#${p}-fg1)" fill-opacity="0.35" stroke="url(#${p}-fg1)" stroke-width="1.2" stroke-linejoin="round"/>
      <path d="M21 26L14 38H34L27 26Z" fill="url(#${p}-fg2)" fill-opacity="0.3" stroke="url(#${p}-fg2)" stroke-width="1.2" stroke-linejoin="round"/>
      <ellipse cx="24" cy="24" rx="14.5" ry="3.2" fill="url(#${p}-fg1)" stroke="#fef3c7" stroke-width="1"/>
      <circle cx="24" cy="24" r="2.4" fill="#ffffff"/>
      <circle cx="21" cy="14" r="1.4" fill="#fde68a"/>
      <circle cx="27.5" cy="33.5" r="1.4" fill="#7dd3fc"/>
    `,
  },

  'disk-ism': {
    palette: PAL_EMERALD_COSMO,
    renderArtwork: (p) => `
      <polygon points="8,24 24,17 40,24 24,31" fill="url(#${p}-fg1)" fill-opacity="0.45" stroke="#6ee7b7" stroke-width="1.3" stroke-linejoin="round"/>
      <polygon points="8,28.5 24,35.5 40,28.5 40,24 24,31 8,24" fill="#0d4a4e" fill-opacity="0.7" stroke="#38bdf8" stroke-width="1.1" stroke-linejoin="round"/>
      <path d="M16 21C16 14 23 12 24 18.5" fill="none" stroke="#fde68a" stroke-width="1.4" stroke-linecap="round"/>
      <path d="M24 18.5C26 12 33 14 32.5 21" fill="none" stroke="#f472b6" stroke-width="1.4" stroke-linecap="round"/>
      <circle cx="24" cy="24" r="2.2" fill="#fde68a"/>
    `,
  },

  'starforge-gmc': {
    palette: PAL_NEBULA_PLUM,
    renderArtwork: (p) => `
      <path d="M10 31C14 23 20 26 24 21C28 16 33 15 38 19" fill="none" stroke="url(#${p}-fg1)" stroke-width="4.2" stroke-linecap="round" stroke-opacity="0.5"/>
      <path d="M12 16C18 19 23 23 28 32C31 35 35 34 38 30" fill="none" stroke="url(#${p}-fg2)" stroke-width="3.2" stroke-linecap="round" stroke-opacity="0.45"/>
      <path d="M24 14.5L25.4 19.6L30.5 21L25.4 22.4L24 27.5L22.6 22.4L17.5 21L22.6 19.6Z" fill="#fde68a"/>
      <circle cx="15" cy="27" r="2" fill="#7dd3fc"/>
      <circle cx="32.5" cy="29.5" r="1.8" fill="#f0abfc"/>
      <circle cx="34" cy="15.5" r="1.5" fill="#ffffff"/>
    `,
  },

  'chem-evo': {
    palette: PAL_SOLAR_AMBER,
    renderArtwork: (p) => `
      <path d="M9 36V11M9 36H39" stroke="#ffffff" stroke-opacity="0.35" stroke-width="1.2" stroke-linecap="round"/>
      <path d="M11 16.5H22.5C26.5 16.5 30 24.5 37.5 31.5" fill="none" stroke="url(#${p}-fg1)" stroke-width="2.5" stroke-linecap="round"/>
      <circle cx="22.5" cy="16.5" r="2.8" fill="#fde68a" stroke="#ffffff" stroke-width="0.9"/>
      <circle cx="15" cy="16.5" r="1.6" fill="#38bdf8"/>
      <circle cx="31" cy="26.5" r="1.9" fill="#fb7185"/>
      <circle cx="36" cy="30.5" r="1.7" fill="#a78bfa"/>
    `,
  },

  'pdr-astrochem': {
    palette: PAL_VIOLET_ASTRO,
    renderArtwork: (p) => `
      <circle cx="11.5" cy="24" r="4.2" fill="url(#${p}-fg2)"/>
      <path d="M17.5 14V34" stroke="#38bdf8" stroke-width="2.4" stroke-linecap="round"/>
      <path d="M23.5 12.5V35.5" stroke="#fbbf24" stroke-width="2.4" stroke-linecap="round" stroke-opacity="0.85"/>
      <path d="M29.5 13.5V34.5" stroke="url(#${p}-fg1)" stroke-width="2.4" stroke-linecap="round" stroke-opacity="0.88"/>
      <polygon points="35.5,19 39,21 39,25 35.5,27 32,25 32,21" fill="none" stroke="#f0abfc" stroke-width="1.4"/>
      <circle cx="35.5" cy="23" r="1.4" fill="#fde68a"/>
    `,
  },

  'galactic-dynamics': {
    palette: PAL_SAPPHIRE,
    renderArtwork: (p) => `
      <ellipse cx="24" cy="24" rx="14.5" ry="6.2" transform="rotate(-32 24 24)" fill="none" stroke="url(#${p}-fg1)" stroke-width="1.5"/>
      <ellipse cx="24" cy="24" rx="14.5" ry="6.2" transform="rotate(32 24 24)" fill="none" stroke="url(#${p}-fg2)" stroke-width="1.5"/>
      <ellipse cx="24" cy="24" rx="14.5" ry="6.2" transform="rotate(90 24 24)" fill="none" stroke="#a5b4fc" stroke-opacity="0.65" stroke-width="1.3"/>
      <circle cx="24" cy="24" r="3.4" fill="#fde68a"/>
      <circle cx="35.5" cy="16.8" r="2" fill="#7dd3fc"/>
      <circle cx="12.5" cy="31.2" r="1.8" fill="#fbbf24"/>
    `,
  },

  'mock-sps': {
    palette: PAL_SOLAR_AMBER,
    renderArtwork: (p) => `
      <path d="M9 34C13 21 17 14 21 18C25 22 28 24 39 27.5V36H9Z" fill="url(#${p}-fg1)" fill-opacity="0.28"/>
      <path d="M9 34C13 21 17 14 21 18C25 22 28 24 39 27.5" fill="none" stroke="url(#${p}-fg1)" stroke-width="2.2" stroke-linecap="round"/>
      <circle cx="15" cy="14" r="2.6" fill="#7dd3fc"/>
      <circle cx="25" cy="13.5" r="2.2" fill="#fde68a"/>
      <circle cx="34" cy="18" r="2.8" fill="#fb7185"/>
    `,
  },

  'sed-fitter': {
    palette: PAL_PRISM_CYAN,
    renderArtwork: (p) => `
      <path d="M8 31C13 18 18 14 23 19C28 24 32 16 39 29" fill="none" stroke="url(#${p}-fg1)" stroke-width="2.1" stroke-linecap="round"/>
      <g stroke="#fde68a" stroke-width="1.2">
        <line x1="13" y1="18" x2="13" y2="25"/><line x1="20" y1="13" x2="20" y2="21"/>
        <line x1="28" y1="18" x2="28" y2="26"/><line x1="35" y1="18" x2="35" y2="26"/>
      </g>
      <circle cx="13" cy="21.5" r="2.1" fill="#fbbf24"/>
      <circle cx="20" cy="17" r="2.1" fill="#fbbf24"/>
      <circle cx="28" cy="22" r="2.1" fill="#f472b6"/>
      <circle cx="35" cy="22" r="2.1" fill="#f472b6"/>
    `,
  },

  'upstream-sed-workbench': {
    palette: PAL_PRISM_CYAN,
    renderArtwork: (p) => `
      <path d="M8 32C12 20 17 14 23 19C28 23 33 15 40 27" fill="none" stroke="url(#${p}-fg1)" stroke-width="2.2" stroke-linecap="round"/>
      <rect x="11" y="25" width="9" height="9" rx="2" fill="none" stroke="#38bdf8" stroke-width="1.4"/>
      <circle cx="15.5" cy="29.5" r="2.2" fill="#38bdf8" fill-opacity="0.7"/>
      <circle cx="24" cy="18.5" r="2.1" fill="#fbbf24"/>
      <circle cx="34" cy="19.5" r="2.1" fill="#34d399"/>
    `,
  },

  'time-series': {
    palette: PAL_EMERALD_COSMO,
    renderArtwork: (p) => `
      <line x1="8" y1="24" x2="40" y2="24" stroke="#ffffff" stroke-opacity="0.25" stroke-width="1"/>
      <path d="M8 24C10.5 14 13.5 14 16 24C18.5 34 21.5 34 24 24C26.5 13 29.5 13 32 24C34.5 33 37.5 33 40 24" fill="none" stroke="url(#${p}-fg1)" stroke-width="2.3" stroke-linecap="round"/>
      <circle cx="12" cy="16.5" r="2" fill="#fde68a"/>
      <circle cx="28" cy="15.8" r="2" fill="#fde68a"/>
      <circle cx="20" cy="31.5" r="1.8" fill="#f472b6"/>
    `,
  },

  'scale-ladder': {
    palette: PAL_SAPPHIRE,
    renderArtwork: (p) => `
      <line x1="14" y1="38" x2="20" y2="10" stroke="url(#${p}-fg1)" stroke-width="2" stroke-linecap="round"/>
      <line x1="34" y1="38" x2="28" y2="10" stroke="url(#${p}-fg1)" stroke-width="2" stroke-linecap="round"/>
      <line x1="15.5" y1="33" x2="32.5" y2="33" stroke="#fde68a" stroke-width="1.8" stroke-linecap="round"/>
      <line x1="17" y1="26.5" x2="31" y2="26.5" stroke="#7dd3fc" stroke-width="1.8" stroke-linecap="round"/>
      <line x1="18.3" y1="20" x2="29.7" y2="20" stroke="#c084fc" stroke-width="1.8" stroke-linecap="round"/>
      <line x1="19.3" y1="14" x2="28.7" y2="14" stroke="#ffffff" stroke-width="1.7" stroke-linecap="round"/>
    `,
  },

  'merger-history': {
    palette: PAL_VIOLET_ASTRO,
    renderArtwork: (p) => `
      <path d="M13 36C13 29 18 28 21 23M22 36C22 30 22 27 24 22M35 36C35 28 29 27 26 22M24 22V12.5" fill="none" stroke="url(#${p}-fg1)" stroke-width="2" stroke-linecap="round"/>
      <circle cx="13" cy="36" r="2.4" fill="#7dd3fc"/>
      <circle cx="22" cy="36" r="2.2" fill="#a5b4fc"/>
      <circle cx="35" cy="36" r="2.6" fill="#f472b6"/>
      <circle cx="24" cy="22" r="2.8" fill="#c084fc"/>
      <circle cx="24" cy="12.5" r="4" fill="url(#${p}-fg2)" stroke="#fef3c7" stroke-width="1.1"/>
    `,
  },

  'morph-env': {
    palette: PAL_NEBULA_PLUM,
    renderArtwork: (p) => `
      <path d="M12 33Q22 24 35 15M14 14Q24 22 35 34" fill="none" stroke="#a855f7" stroke-opacity="0.55" stroke-width="1.6" stroke-linecap="round"/>
      <ellipse cx="16.5" cy="17.5" rx="5.5" ry="3.2" transform="rotate(-30 16.5 17.5)" fill="url(#${p}-fg2)" stroke="#fef3c7" stroke-width="0.9"/>
      <circle cx="32.5" cy="29.5" r="5.2" fill="none" stroke="url(#${p}-fg1)" stroke-width="1.6"/>
      <path d="M29 29.5C30 26.5 35 26.5 36 29.5" fill="none" stroke="#7dd3fc" stroke-width="1.3" stroke-linecap="round"/>
      <circle cx="32.5" cy="29.5" r="1.8" fill="#ffffff"/>
      <circle cx="35" cy="15" r="2" fill="#f0abfc"/>
      <circle cx="12" cy="33" r="1.9" fill="#38bdf8"/>
    `,
  },

  'mhd-topology': {
    palette: PAL_PRISM_CYAN,
    renderArtwork: (p) => `
      <path d="M10 17C16 9 32 9 38 17C32 25 16 25 10 31C16 39 32 39 38 31" fill="none" stroke="url(#${p}-fg1)" stroke-width="2" stroke-linecap="round"/>
      <path d="M10 31C16 23 32 23 38 17" fill="none" stroke="url(#${p}-fg2)" stroke-width="1.8" stroke-linecap="round"/>
      <circle cx="24" cy="24" r="3" fill="#fde68a" stroke="#ffffff" stroke-width="1"/>
      <circle cx="10" cy="17" r="1.6" fill="#67e8f9"/>
      <circle cx="38" cy="31" r="1.6" fill="#34d399"/>
    `,
  },

  'dust-polarization': {
    palette: PAL_SOLAR_AMBER,
    renderArtwork: (p) => `
      <path d="M9 17C18 11 30 11 39 17" fill="none" stroke="url(#${p}-fg1)" stroke-width="1.5" stroke-linecap="round" stroke-dasharray="4 2.5"/>
      <path d="M8 24C18 17.5 30 17.5 40 24" fill="none" stroke="url(#${p}-fg1)" stroke-width="1.9" stroke-linecap="round"/>
      <path d="M9 31C18 25 30 25 39 31" fill="none" stroke="url(#${p}-fg2)" stroke-width="1.6" stroke-linecap="round" stroke-dasharray="4 2.5"/>
      <ellipse cx="17" cy="21" rx="3.2" ry="1.4" transform="rotate(-20 17 21)" fill="#fde68a"/>
      <ellipse cx="24" cy="20" rx="3.6" ry="1.5" fill="#fb7185"/>
      <ellipse cx="31" cy="21" rx="3.2" ry="1.4" transform="rotate(20 31 21)" fill="#38bdf8"/>
      <ellipse cx="24" cy="28" rx="3.4" ry="1.4" fill="#fde68a"/>
    `,
  },

  'proto-disk': {
    palette: PAL_SOLAR_AMBER,
    renderArtwork: (p) => `
      <ellipse cx="24" cy="24" rx="16.5" ry="7.4" transform="rotate(-18 24 24)" fill="url(#${p}-fg1)" fill-opacity="0.28" stroke="url(#${p}-fg1)" stroke-width="2.1"/>
      <ellipse cx="24" cy="24" rx="11.5" ry="5" transform="rotate(-18 24 24)" fill="none" stroke="#120906" stroke-width="2"/>
      <ellipse cx="24" cy="24" rx="7.6" ry="3.3" transform="rotate(-18 24 24)" fill="none" stroke="#fde68a" stroke-width="1.4"/>
      <circle cx="24" cy="24" r="3.4" fill="#ffffff"/>
      <circle cx="34.2" cy="20.6" r="2.2" fill="#38bdf8" stroke="#e0f2fe" stroke-width="0.9"/>
    `,
  },

  'stellar-wind': {
    palette: PAL_SAPPHIRE,
    renderArtwork: (p) => `
      <path d="M13 13C6.5 19.5 6.5 28.5 13 35" fill="none" stroke="url(#${p}-fg1)" stroke-width="2.2" stroke-linecap="round"/>
      <circle cx="25" cy="24" r="11" fill="url(#${p}-fg1)" fill-opacity="0.16" stroke="url(#${p}-fg1)" stroke-width="1.4"/>
      <circle cx="25" cy="24" r="6.5" fill="none" stroke="#fde68a" stroke-opacity="0.6" stroke-width="1.1" stroke-dasharray="2 2"/>
      <circle cx="25" cy="24" r="3.2" fill="#ffffff"/>
      <path d="M25 18V20M25 28V30M19 24H21M29 24H31" stroke="#fde68a" stroke-width="1.3" stroke-linecap="round"/>
    `,
  },

  // =========================================================================
  // 3. High-Energy & Clusters (12 Science Labs)
  // =========================================================================

  'xrism-sz': {
    palette: PAL_VIOLET_ASTRO,
    renderArtwork: (p) => `
      <circle cx="24" cy="22" r="11" fill="url(#${p}-fg1)" fill-opacity="0.28" stroke="#a5b4fc" stroke-width="1.2"/>
      <circle cx="24" cy="22" r="5.5" fill="#c084fc" fill-opacity="0.45"/>
      <path d="M9 34H17L20.5 17L23.5 34H27.5L30.5 24.5L33 34H39" fill="none" stroke="url(#${p}-fg2)" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/>
      <circle cx="20.5" cy="17" r="1.8" fill="#ffffff"/>
    `,
  },

  'gw-smbh': {
    palette: PAL_PRISM_CYAN,
    renderArtwork: (p) => `
      <circle cx="24" cy="20" r="12" fill="none" stroke="url(#${p}-fg1)" stroke-opacity="0.45" stroke-width="1.2"/>
      <circle cx="24" cy="20" r="8" fill="none" stroke="url(#${p}-fg1)" stroke-opacity="0.78" stroke-width="1.4"/>
      <circle cx="20.5" cy="19.5" r="2.7" fill="#061020" stroke="#fde68a" stroke-width="1.4"/>
      <circle cx="27.5" cy="20.5" r="2.3" fill="#061020" stroke="#67e8f9" stroke-width="1.4"/>
      <path d="M9 36C12 33 14 39 17 36C19.5 33 21 39 23.5 36C25.5 32.5 27 39.5 29 35.5C30.5 31.5 31.5 39 33 35L35 36H39" fill="none" stroke="url(#${p}-fg2)" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>
    `,
  },

  'agn-smbh': {
    palette: PAL_CRIMSON_PLASMA,
    renderArtwork: (p) => `
      <path d="M24 22L21.5 8H26.5Z" fill="url(#${p}-fg2)" fill-opacity="0.88"/>
      <path d="M24 26L21.5 40H26.5Z" fill="url(#${p}-fg2)" fill-opacity="0.88"/>
      <ellipse cx="24" cy="24" rx="15" ry="4.5" transform="rotate(-12 24 24)" fill="none" stroke="url(#${p}-fg1)" stroke-width="2.5"/>
      <circle cx="24" cy="24" r="4.5" fill="#0a040a" stroke="#fde68a" stroke-width="1.5"/>
      <circle cx="24" cy="24" r="1.8" fill="#000000"/>
    `,
  },

  'xray-binary': {
    palette: PAL_SAPPHIRE,
    renderArtwork: (p) => `
      <circle cx="14.5" cy="25" r="6.2" fill="url(#${p}-fg1)" stroke="#e0f2fe" stroke-width="1"/>
      <path d="M20.5 24C24.5 23.5 26 19 30.5 20.5" fill="none" stroke="url(#${p}-fg2)" stroke-width="2.2" stroke-linecap="round"/>
      <ellipse cx="33" cy="23.5" rx="6.2" ry="2.8" transform="rotate(-24 33 23.5)" fill="none" stroke="url(#${p}-fg2)" stroke-width="1.9"/>
      <circle cx="33" cy="23.5" r="2.2" fill="#ffffff"/>
      <path d="M33 16.5V19.5M33 27.5V30.5" stroke="#7dd3fc" stroke-width="1.3" stroke-linecap="round"/>
    `,
  },

  'neutron-star': {
    palette: PAL_PRISM_CYAN,
    renderArtwork: (p) => `
      <path d="M24 24L13 9L18 9Z" fill="url(#${p}-fg2)" fill-opacity="0.8"/>
      <path d="M24 24L35 39L30 39Z" fill="url(#${p}-fg2)" fill-opacity="0.8"/>
      <ellipse cx="24" cy="24" rx="14" ry="8.5" transform="rotate(34 24 24)" fill="none" stroke="url(#${p}-fg1)" stroke-width="1.35" stroke-dasharray="3 2"/>
      <ellipse cx="24" cy="24" rx="10" ry="5.5" transform="rotate(34 24 24)" fill="none" stroke="#67e8f9" stroke-width="1.2"/>
      <circle cx="24" cy="24" r="4.8" fill="#e0f2fe" stroke="#38bdf8" stroke-width="1.6"/>
      <circle cx="24" cy="24" r="2" fill="#ffffff"/>
    `,
  },

  'blazar-neutrino': {
    palette: PAL_CRIMSON_PLASMA,
    renderArtwork: (p) => `
      <polygon points="10,36 28,11 37,20" fill="url(#${p}-fg1)" fill-opacity="0.34" stroke="url(#${p}-fg1)" stroke-width="1.2" stroke-linejoin="round"/>
      <line x1="11" y1="35" x2="36.5" y2="11.5" stroke="url(#${p}-fg2)" stroke-width="2.4" stroke-linecap="round"/>
      <circle cx="12.5" cy="33.5" r="4" fill="#fde68a" stroke="#ffffff" stroke-width="1.1"/>
      <circle cx="26" cy="21" r="2.2" fill="#7dd3fc"/>
      <circle cx="35.5" cy="12.5" r="2.4" fill="#e0f2fe"/>
    `,
  },

  'grb-afterglow': {
    palette: PAL_SOLAR_AMBER,
    renderArtwork: (p) => `
      <path d="M12 36L24 10L36 36" fill="url(#${p}-fg1)" fill-opacity="0.25" stroke="url(#${p}-fg1)" stroke-width="1.4" stroke-linejoin="round"/>
      <path d="M15 24C20 19.5 28 19.5 33 24" fill="none" stroke="#fde68a" stroke-width="1.8" stroke-linecap="round"/>
      <path d="M13 30C19.5 25 28.5 25 35 30" fill="none" stroke="url(#${p}-fg2)" stroke-width="1.6" stroke-linecap="round"/>
      <circle cx="24" cy="12" r="3.4" fill="#ffffff" stroke="#fbbf24" stroke-width="1.4"/>
    `,
  },

  'cosmic-rays': {
    palette: PAL_NEBULA_PLUM,
    renderArtwork: (p) => `
      <line x1="24" y1="8.5" x2="24" y2="18.5" stroke="#fde68a" stroke-width="2.4" stroke-linecap="round"/>
      <path d="M24 18.5L14 31M24 18.5L21 37M24 18.5L28 37M24 18.5L35 30M18.5 25.5L11 36M29.5 24.5L37 36" fill="none" stroke="url(#${p}-fg1)" stroke-width="1.5" stroke-linecap="round"/>
      <circle cx="24" cy="18.5" r="2.8" fill="#ffffff" stroke="#f472b6" stroke-width="1.2"/>
      <circle cx="14" cy="31" r="1.5" fill="#7dd3fc"/>
      <circle cx="28" cy="37" r="1.5" fill="#fde68a"/>
      <circle cx="35" cy="30" r="1.5" fill="#f0abfc"/>
    `,
  },

  'transients': {
    palette: PAL_CRIMSON_PLASMA,
    renderArtwork: (p) => `
      <path d="M18 10L19.6 15.4L25 17L19.6 18.6L18 24L16.4 18.6L11 17L16.4 15.4Z" fill="#fde68a"/>
      <path d="M9 36H13L18 23.5C21 29.5 27.5 34 39 35.5" fill="none" stroke="url(#${p}-fg1)" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"/>
      <circle cx="18" cy="23.5" r="2.1" fill="#ffffff"/>
      <circle cx="28" cy="32.5" r="1.6" fill="#7dd3fc"/>
    `,
  },

  'radio-observatory': {
    palette: PAL_EMERALD_COSMO,
    renderArtwork: (p) => `
      <path d="M11 21C13 31 23 36 33 31" fill="url(#${p}-fg1)" fill-opacity="0.3" stroke="url(#${p}-fg1)" stroke-width="2.1" stroke-linecap="round"/>
      <line x1="21" y1="29" x2="28" y2="19" stroke="#e2e8f0" stroke-width="1.5" stroke-linecap="round"/>
      <line x1="17" y1="33.5" x2="24" y2="39" stroke="#6ee7b7" stroke-width="1.8" stroke-linecap="round"/>
      <line x1="14" y1="39" x2="27" y2="39" stroke="#6ee7b7" stroke-width="1.8" stroke-linecap="round"/>
      <circle cx="28.5" cy="18.5" r="2" fill="#fde68a"/>
      <path d="M29 13C33 13 36 16 36 20M31 9.5C36.5 9.5 39.5 13 39.5 18.5" fill="none" stroke="url(#${p}-fg2)" stroke-width="1.4" stroke-linecap="round"/>
    `,
  },

  'shocks-cavities': {
    palette: PAL_VIOLET_ASTRO,
    renderArtwork: (p) => `
      <ellipse cx="16.5" cy="24" rx="6.5" ry="8.5" fill="#0a0821" fill-opacity="0.82" stroke="url(#${p}-fg1)" stroke-width="1.7"/>
      <ellipse cx="31.5" cy="24" rx="6.5" ry="8.5" fill="#0a0821" fill-opacity="0.82" stroke="url(#${p}-fg1)" stroke-width="1.7"/>
      <circle cx="24" cy="24" r="15" fill="none" stroke="url(#${p}-fg2)" stroke-opacity="0.55" stroke-width="1.25" stroke-dasharray="3 2.5"/>
      <circle cx="24" cy="24" r="3" fill="#fde68a"/>
    `,
  },

  'multi-messenger': {
    palette: PAL_SAPPHIRE,
    renderArtwork: (p) => `
      <path d="M10 13C14 17 19 20 24 24" fill="none" stroke="#fde68a" stroke-width="2" stroke-linecap="round"/>
      <path d="M38 13C34 17 29 20 24 24" fill="none" stroke="#38bdf8" stroke-width="2" stroke-linecap="round"/>
      <path d="M10 35C14 31 19 28 24 24" fill="none" stroke="#f472b6" stroke-width="2" stroke-linecap="round"/>
      <path d="M38 35C34 31 29 28 24 24" fill="none" stroke="#34d399" stroke-width="2" stroke-linecap="round"/>
      <circle cx="24" cy="24" r="5.2" fill="url(#${p}-fg1)" fill-opacity="0.4" stroke="#ffffff" stroke-width="1.3"/>
      <circle cx="24" cy="24" r="2.2" fill="#ffffff"/>
      <circle cx="10" cy="13" r="1.9" fill="#fde68a"/>
      <circle cx="38" cy="13" r="1.9" fill="#38bdf8"/>
      <circle cx="10" cy="35" r="1.9" fill="#f472b6"/>
      <circle cx="38" cy="35" r="1.9" fill="#34d399"/>
    `,
  },

  // =========================================================================
  // 4. Cosmology & Exoplanets (11 Science Labs)
  // =========================================================================

  'lss-bao': {
    palette: PAL_VIOLET_ASTRO,
    renderArtwork: (p) => `
      <circle cx="24" cy="24" r="12.5" fill="none" stroke="url(#${p}-fg1)" stroke-width="2.2" stroke-dasharray="4 2"/>
      <path d="M11 16L24 24L37 15M14 34L24 24L35 34" fill="none" stroke="#a5b4fc" stroke-opacity="0.55" stroke-width="1.2"/>
      <circle cx="24" cy="24" r="3.4" fill="#fde68a"/>
      <circle cx="13" cy="18" r="2" fill="#7dd3fc"/>
      <circle cx="35.5" cy="19.5" r="2" fill="#f472b6"/>
      <circle cx="17" cy="34.5" r="1.9" fill="#a5b4fc"/>
      <circle cx="32" cy="33.5" r="2" fill="#38bdf8"/>
    `,
  },

  'cmb-spectra': {
    palette: PAL_SOLAR_AMBER,
    renderArtwork: (p) => `
      <ellipse cx="24" cy="16.5" rx="12" ry="6.2" fill="url(#${p}-fg2)" fill-opacity="0.35" stroke="url(#${p}-fg1)" stroke-width="1.3"/>
      <path d="M16 16C19 13.5 23 19 28 15C30 13.5 32 15.5 33.5 17" fill="none" stroke="#fde68a" stroke-width="1.4" stroke-linecap="round"/>
      <path d="M8 36C12 36 14 25 17.5 25C21 25 22 34 25 34C27.5 34 28.5 28.5 31 28.5C33.5 28.5 35 34.5 39.5 35.5" fill="none" stroke="url(#${p}-fg1)" stroke-width="2.1" stroke-linecap="round"/>
      <circle cx="17.5" cy="25" r="1.8" fill="#ffffff"/>
    `,
  },

  'reionization': {
    palette: PAL_PRISM_CYAN,
    renderArtwork: (p) => `
      <circle cx="18" cy="20" r="8.5" fill="url(#${p}-fg1)" fill-opacity="0.28" stroke="#67e8f9" stroke-width="1.5"/>
      <circle cx="30" cy="28" r="7.5" fill="url(#${p}-fg1)" fill-opacity="0.26" stroke="#38bdf8" stroke-width="1.5"/>
      <circle cx="31" cy="14.5" r="4.5" fill="url(#${p}-fg2)" fill-opacity="0.28" stroke="#f472b6" stroke-width="1.3"/>
      <circle cx="18" cy="20" r="2.1" fill="#fde68a"/>
      <circle cx="30" cy="28" r="1.9" fill="#fde68a"/>
      <circle cx="31" cy="14.5" r="1.4" fill="#ffffff"/>
    `,
  },

  'igm-eor': {
    palette: PAL_EMERALD_COSMO,
    renderArtwork: (p) => `
      <circle cx="11" cy="14" r="3" fill="#fde68a"/>
      <line x1="14" y1="14" x2="39" y2="14" stroke="#6ee7b7" stroke-opacity="0.7" stroke-width="1.2" stroke-dasharray="2.5 2"/>
      <path d="M8 23H12L13.5 34L15 23H18.5L20 31.5L21.5 23H24L25.5 36.5L27 23H30.5L32 30L33.5 23H36L37.5 33L39 23" fill="none" stroke="url(#${p}-fg1)" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>
    `,
  },

  'cosmo-evolution': {
    palette: PAL_VIOLET_ASTRO,
    renderArtwork: (p) => `
      <path d="M10 24C16 22 24 14 38 11V37C24 34 16 26 10 24Z" fill="url(#${p}-fg1)" fill-opacity="0.24" stroke="url(#${p}-fg1)" stroke-width="1.6" stroke-linejoin="round"/>
      <ellipse cx="38" cy="24" rx="2.2" ry="13" fill="url(#${p}-fg2)" fill-opacity="0.3" stroke="#e0e7ff" stroke-width="1.1"/>
      <circle cx="10.5" cy="24" r="3" fill="#ffffff" stroke="#fde68a" stroke-width="1.4"/>
      <circle cx="22" cy="21" r="1.5" fill="#fde68a"/>
      <circle cx="29" cy="26.5" r="1.7" fill="#7dd3fc"/>
      <circle cx="32" cy="18.5" r="1.4" fill="#f472b6"/>
    `,
  },

  'dm-halo-lab': {
    palette: PAL_SAPPHIRE,
    renderArtwork: (p) => `
      <circle cx="24" cy="24" r="14.5" fill="url(#${p}-fg1)" fill-opacity="0.16" stroke="#818cf8" stroke-opacity="0.6" stroke-width="1.2"/>
      <circle cx="24" cy="24" r="9.5" fill="url(#${p}-fg1)" fill-opacity="0.26" stroke="#7dd3fc" stroke-width="1.3"/>
      <circle cx="24" cy="24" r="4.8" fill="url(#${p}-fg2)" fill-opacity="0.7" stroke="#fde68a" stroke-width="1.2"/>
      <path d="M12 36C16 32 20 20 24 12C28 20 32 32 36 36" fill="none" stroke="#ffffff" stroke-opacity="0.55" stroke-width="1.2" stroke-linecap="round"/>
    `,
  },

  'substructure-lab': {
    palette: PAL_NEBULA_PLUM,
    renderArtwork: (p) => `
      <circle cx="24" cy="24" r="13.5" fill="none" stroke="url(#${p}-fg1)" stroke-opacity="0.45" stroke-width="1.2" stroke-dasharray="3 2.5"/>
      <path d="M12 18C17 10 31 10 36 19" fill="none" stroke="#7dd3fc" stroke-width="1.5" stroke-linecap="round"/>
      <path d="M35 31C29 37 17 36 13 29" fill="none" stroke="#f0abfc" stroke-width="1.4" stroke-linecap="round"/>
      <circle cx="24" cy="24" r="4.5" fill="url(#${p}-fg2)" stroke="#fef3c7" stroke-width="1"/>
      <circle cx="14" cy="16" r="2.4" fill="#7dd3fc"/>
      <circle cx="35" cy="19" r="2.2" fill="#f0abfc"/>
      <circle cx="32" cy="33" r="2.5" fill="#fde68a"/>
      <circle cx="15" cy="31" r="1.9" fill="#38bdf8"/>
    `,
  },

  'lensing-phase-space': {
    palette: PAL_SOLAR_AMBER,
    renderArtwork: (p) => `
      <circle cx="24" cy="24" r="12.5" fill="none" stroke="url(#${p}-fg2)" stroke-width="2.4" stroke-dasharray="14 5 11 5" stroke-linecap="round"/>
      <circle cx="24" cy="24" r="12.5" fill="none" stroke="#e0f2fe" stroke-opacity="0.5" stroke-width="0.9"/>
      <ellipse cx="24" cy="24" rx="5.2" ry="3.8" transform="rotate(-20 24 24)" fill="url(#${p}-fg1)" stroke="#fef3c7" stroke-width="1"/>
      <circle cx="24" cy="24" r="1.6" fill="#ffffff"/>
      <circle cx="12.2" cy="20" r="1.8" fill="#7dd3fc"/>
      <circle cx="35.8" cy="28" r="1.8" fill="#7dd3fc"/>
    `,
  },

  'exoplanet-spec': {
    palette: PAL_SOLAR_AMBER,
    renderArtwork: (p) => `
      <circle cx="24" cy="21" r="11" fill="url(#${p}-fg1)" stroke="#fef3c7" stroke-width="1.2"/>
      <circle cx="27.5" cy="22.5" r="4.6" fill="#0d0914" stroke="#38bdf8" stroke-width="1.6"/>
      <path d="M9 36H19L22 39.5H27L30 36H39" fill="none" stroke="#7dd3fc" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
    `,
  },

  'habitability-ebm': {
    palette: PAL_EMERALD_COSMO,
    renderArtwork: (p) => `
      <circle cx="24" cy="24" r="11.5" fill="url(#${p}-fg1)" fill-opacity="0.35" stroke="#6ee7b7" stroke-width="1.6"/>
      <path d="M16 16.5C19.5 14 28.5 14 32 16.5" fill="none" stroke="#ffffff" stroke-width="2.2" stroke-linecap="round"/>
      <path d="M16.5 31.5C20 34 28 34 31.5 31.5" fill="none" stroke="#ffffff" stroke-width="2.2" stroke-linecap="round"/>
      <path d="M13 24C18 22 25 26 35 23.5" fill="none" stroke="#fde68a" stroke-width="1.8" stroke-linecap="round"/>
      <path d="M8 31C15 39 33 39 40 31" fill="none" stroke="#34d399" stroke-opacity="0.65" stroke-width="1.3" stroke-dasharray="3 2"/>
    `,
  },

  'stellar-evo': {
    palette: PAL_SAPPHIRE,
    renderArtwork: (p) => `
      <path d="M10 37V11M10 37H38" stroke="#ffffff" stroke-opacity="0.32" stroke-width="1.2" stroke-linecap="round"/>
      <path d="M13 13C18 19 25 27 35 34" fill="none" stroke="url(#${p}-fg1)" stroke-width="2.6" stroke-linecap="round"/>
      <path d="M23 24C26 20 30 16 35 14" fill="none" stroke="url(#${p}-fg2)" stroke-width="2.2" stroke-linecap="round"/>
      <circle cx="14" cy="14" r="2.2" fill="#7dd3fc"/>
      <circle cx="34.5" cy="14.5" r="2.6" fill="#fb7185"/>
      <circle cx="16.5" cy="32" r="1.9" fill="#e0f2fe"/>
    `,
  },

  // =========================================================================
  // 5. Data & Compute (16 Science Labs)
  // =========================================================================

  'open-hdf5': {
    palette: PAL_TITANIUM_SLATE,
    renderArtwork: (p) => `
      <ellipse cx="24" cy="14.5" rx="12" ry="4.2" fill="url(#${p}-fg1)" fill-opacity="0.45" stroke="#93c5fd" stroke-width="1.4"/>
      <path d="M12 14.5V23.5C12 25.8 17.4 27.7 24 27.7C30.6 27.7 36 25.8 36 23.5V14.5" fill="url(#${p}-fg1)" fill-opacity="0.18" stroke="#60a5fa" stroke-width="1.4"/>
      <path d="M12 23.5V32.5C12 34.8 17.4 36.7 24 36.7C30.6 36.7 36 34.8 36 32.5V23.5" fill="url(#${p}-fg2)" fill-opacity="0.16" stroke="#38bdf8" stroke-width="1.4"/>
      <circle cx="24" cy="14.5" r="2" fill="#fde68a"/>
    `,
  },

  'universal-importer': {
    palette: PAL_PRISM_CYAN,
    renderArtwork: (p) => `
      <path d="M11 13H37L27.5 25V35.5L20.5 32.5V25Z" fill="url(#${p}-fg1)" fill-opacity="0.3" stroke="url(#${p}-fg1)" stroke-width="1.6" stroke-linejoin="round"/>
      <line x1="24" y1="8.5" x2="24" y2="20" stroke="#fde68a" stroke-width="2" stroke-linecap="round"/>
      <path d="M20 16.5L24 20.5L28 16.5" fill="none" stroke="#fde68a" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
      <circle cx="15" cy="10" r="1.7" fill="#67e8f9"/>
      <circle cx="33" cy="10" r="1.7" fill="#f472b6"/>
    `,
  },

  'remote-compute': {
    palette: PAL_TITANIUM_SLATE,
    renderArtwork: (p) => `
      <rect x="10" y="11" width="28" height="7.5" rx="2.4" fill="url(#${p}-fg1)" fill-opacity="0.25" stroke="url(#${p}-fg1)" stroke-width="1.4"/>
      <rect x="10" y="21" width="28" height="7.5" rx="2.4" fill="url(#${p}-fg1)" fill-opacity="0.2" stroke="#60a5fa" stroke-width="1.4"/>
      <rect x="10" y="31" width="28" height="7.5" rx="2.4" fill="url(#${p}-fg1)" fill-opacity="0.16" stroke="#2dd4bf" stroke-width="1.4"/>
      <circle cx="15" cy="14.7" r="1.5" fill="#fde68a"/>
      <circle cx="15" cy="24.7" r="1.5" fill="#34d399"/>
      <circle cx="15" cy="34.7" r="1.5" fill="#38bdf8"/>
      <line x1="21" y1="14.7" x2="33" y2="14.7" stroke="#e2e8f0" stroke-opacity="0.6" stroke-width="1.4" stroke-linecap="round"/>
      <line x1="21" y1="24.7" x2="33" y2="24.7" stroke="#e2e8f0" stroke-opacity="0.6" stroke-width="1.4" stroke-linecap="round"/>
      <line x1="21" y1="34.7" x2="33" y2="34.7" stroke="#e2e8f0" stroke-opacity="0.6" stroke-width="1.4" stroke-linecap="round"/>
    `,
  },

  'project-bundler': {
    palette: PAL_SOLAR_AMBER,
    renderArtwork: (p) => `
      <polygon points="24,10 37,17 24,24 11,17" fill="url(#${p}-fg1)" fill-opacity="0.45" stroke="#fef3c7" stroke-width="1.3" stroke-linejoin="round"/>
      <polygon points="11,17 24,24 24,38 11,31" fill="url(#${p}-fg1)" fill-opacity="0.22" stroke="url(#${p}-fg1)" stroke-width="1.3" stroke-linejoin="round"/>
      <polygon points="24,24 37,17 37,31 24,38" fill="url(#${p}-fg2)" fill-opacity="0.26" stroke="url(#${p}-fg2)" stroke-width="1.3" stroke-linejoin="round"/>
      <line x1="17.5" y1="13.5" x2="30.5" y2="20.5" stroke="#ffffff" stroke-width="1.5"/>
      <circle cx="24" cy="17" r="2.1" fill="#ffffff"/>
    `,
  },

  'figure-composer': {
    palette: PAL_VIOLET_ASTRO,
    renderArtwork: (p) => `
      <rect x="10" y="10" width="28" height="28" rx="3.2" fill="#0f172a" fill-opacity="0.68" stroke="url(#${p}-fg1)" stroke-width="1.5"/>
      <rect x="13" y="13" width="13" height="11" rx="1.5" fill="url(#${p}-fg1)" fill-opacity="0.32" stroke="#a5b4fc" stroke-width="1"/>
      <path d="M14.5 21.5L18 17.5L21 19.5L24.5 15" fill="none" stroke="#fde68a" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>
      <rect x="28.5" y="13" width="6.5" height="11" rx="1.5" fill="url(#${p}-fg2)" fill-opacity="0.65"/>
      <rect x="13" y="26.5" width="22" height="8.5" rx="1.5" fill="#1e293b" stroke="#7dd3fc" stroke-width="1"/>
      <path d="M15 32.5C19 28.5 25 33.5 33 29" fill="none" stroke="#38bdf8" stroke-width="1.5" stroke-linecap="round"/>
    `,
  },

  'export-studio': {
    palette: PAL_EMERALD_COSMO,
    renderArtwork: (p) => `
      <rect x="11" y="12" width="19" height="24" rx="2.8" fill="url(#${p}-fg1)" fill-opacity="0.22" stroke="url(#${p}-fg1)" stroke-width="1.5"/>
      <path d="M14.5 29L18.5 23L22 26L26.5 19" fill="none" stroke="#6ee7b7" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>
      <path d="M26 24L37 13M30.5 13H37V19.5" fill="none" stroke="url(#${p}-fg2)" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"/>
    `,
  },

  'ml-phase-space': {
    palette: PAL_NEBULA_PLUM,
    renderArtwork: (p) => `
      <ellipse cx="16.5" cy="17.5" rx="6.5" ry="5.5" fill="url(#${p}-fg1)" fill-opacity="0.22" stroke="#38bdf8" stroke-width="1.2" stroke-dasharray="2.5 2"/>
      <ellipse cx="32" cy="19" rx="6" ry="5.5" fill="url(#${p}-fg2)" fill-opacity="0.22" stroke="#fbbf24" stroke-width="1.2" stroke-dasharray="2.5 2"/>
      <ellipse cx="24" cy="32.5" rx="7" ry="5" fill="#f472b6" fill-opacity="0.22" stroke="#f472b6" stroke-width="1.2" stroke-dasharray="2.5 2"/>
      <circle cx="15" cy="16.5" r="1.8" fill="#7dd3fc"/><circle cx="18.5" cy="19" r="1.5" fill="#38bdf8"/>
      <circle cx="31" cy="17.5" r="1.8" fill="#fde68a"/><circle cx="34" cy="20.5" r="1.5" fill="#fbbf24"/>
      <circle cx="22" cy="32" r="1.8" fill="#f0abfc"/><circle cx="26.5" cy="33" r="1.6" fill="#f472b6"/>
    `,
  },

  'vo-interop': {
    palette: PAL_SAPPHIRE,
    renderArtwork: (p) => `
      <circle cx="24" cy="24" r="9" fill="url(#${p}-fg1)" fill-opacity="0.24" stroke="url(#${p}-fg1)" stroke-width="1.5"/>
      <ellipse cx="24" cy="24" rx="4.2" ry="9" fill="none" stroke="#bae6fd" stroke-opacity="0.6" stroke-width="1.1"/>
      <line x1="15" y1="24" x2="33" y2="24" stroke="#bae6fd" stroke-opacity="0.6" stroke-width="1.1"/>
      <circle cx="12" cy="13" r="2.6" fill="#fde68a"/>
      <circle cx="36" cy="14" r="2.6" fill="#34d399"/>
      <circle cx="35" cy="35" r="2.6" fill="#f472b6"/>
      <path d="M14 15L18.5 19M34 16L29.5 19.5M33 33L29.5 29.5" stroke="#ffffff" stroke-opacity="0.7" stroke-width="1.3" stroke-linecap="round"/>
    `,
  },

  'archive-collector': {
    palette: PAL_TITANIUM_SLATE,
    renderArtwork: (p) => `
      <rect x="10" y="11" width="11" height="12" rx="2.5" fill="url(#${p}-fg1)" fill-opacity="0.28" stroke="#93c5fd" stroke-width="1.35"/>
      <rect x="27" y="11" width="11" height="12" rx="2.5" fill="url(#${p}-fg1)" fill-opacity="0.28" stroke="#2dd4bf" stroke-width="1.35"/>
      <path d="M15.5 23V27.5L24 31L32.5 27.5V23" fill="none" stroke="url(#${p}-fg2)" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
      <rect x="17" y="30.5" width="14" height="7" rx="2.2" fill="url(#${p}-fg2)" fill-opacity="0.35" stroke="#fde68a" stroke-width="1.35"/>
      <circle cx="24" cy="34" r="1.5" fill="#ffffff"/>
    `,
  },

  'macro-recorder': {
    palette: PAL_CRIMSON_PLASMA,
    renderArtwork: (p) => `
      <path d="M35.5 24A11.5 11.5 0 1 1 32 15.8" fill="none" stroke="url(#${p}-fg2)" stroke-width="2" stroke-linecap="round"/>
      <path d="M32.5 11.5V16.5H27.5" fill="none" stroke="#38bdf8" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/>
      <circle cx="24" cy="24" r="6" fill="url(#${p}-fg1)" stroke="#ffe4e6" stroke-width="1.3"/>
      <circle cx="24" cy="24" r="2.2" fill="#ffffff"/>
    `,
  },

  'workflow-workbench': {
    palette: PAL_EMERALD_COSMO,
    renderArtwork: (p) => `
      <path d="M16 15H22C24 15 24 24 26 24H32M16 33H22C24 33 24 24 26 24" fill="none" stroke="url(#${p}-fg1)" stroke-width="2" stroke-linecap="round"/>
      <rect x="9.5" y="11" width="8" height="8" rx="2.2" fill="#38bdf8" fill-opacity="0.45" stroke="#bae6fd" stroke-width="1.3"/>
      <rect x="9.5" y="29" width="8" height="8" rx="2.2" fill="#f472b6" fill-opacity="0.45" stroke="#fbcfe8" stroke-width="1.3"/>
      <rect x="30.5" y="20" width="8.5" height="8.5" rx="2.4" fill="url(#${p}-fg2)" stroke="#fef3c7" stroke-width="1.3"/>
    `,
  },

  'adaptive-lod': {
    palette: PAL_PRISM_CYAN,
    renderArtwork: (p) => `
      <rect x="10" y="10" width="28" height="28" rx="2.5" fill="none" stroke="url(#${p}-fg1)" stroke-width="1.4"/>
      <line x1="24" y1="10" x2="24" y2="38" stroke="#38bdf8" stroke-opacity="0.6" stroke-width="1.2"/>
      <line x1="10" y1="24" x2="38" y2="24" stroke="#38bdf8" stroke-opacity="0.6" stroke-width="1.2"/>
      <line x1="31" y1="10" x2="31" y2="24" stroke="#fde68a" stroke-width="1.2"/>
      <line x1="24" y1="17" x2="38" y2="17" stroke="#fde68a" stroke-width="1.2"/>
      <rect x="24" y="17" width="7" height="7" fill="url(#${p}-fg2)" fill-opacity="0.55" stroke="#ffffff" stroke-width="1"/>
      <circle cx="27.5" cy="20.5" r="1.6" fill="#ffffff"/>
    `,
  },

  'perf-profiler': {
    palette: PAL_SOLAR_AMBER,
    renderArtwork: (p) => `
      <path d="M11 31A14 14 0 1 1 37 31" fill="none" stroke="url(#${p}-fg1)" stroke-width="2.6" stroke-linecap="round"/>
      <line x1="24" y1="27" x2="32.5" y2="17.5" stroke="#ffffff" stroke-width="2.1" stroke-linecap="round"/>
      <circle cx="24" cy="27" r="3" fill="#fde68a" stroke="#ffffff" stroke-width="1"/>
      <rect x="14" y="34.5" width="4" height="3.5" rx="1" fill="#38bdf8"/>
      <rect x="20" y="33" width="4" height="5" rx="1" fill="#34d399"/>
      <rect x="26" y="31.5" width="4" height="6.5" rx="1" fill="#fbbf24"/>
      <rect x="32" y="34" width="4" height="4" rx="1" fill="#fb7185"/>
    `,
  },

  'notebook-console': {
    palette: PAL_TITANIUM_SLATE,
    renderArtwork: (p) => `
      <rect x="9.5" y="11" width="29" height="26" rx="3.2" fill="#091324" fill-opacity="0.72" stroke="url(#${p}-fg1)" stroke-width="1.45"/>
      <path d="M14 18.5L17.8 21.5L14 24.5" fill="none" stroke="#fde68a" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/>
      <line x1="21" y1="19" x2="33" y2="19" stroke="#7dd3fc" stroke-width="1.7" stroke-linecap="round"/>
      <line x1="21" y1="24" x2="29" y2="24" stroke="#34d399" stroke-width="1.7" stroke-linecap="round"/>
      <path d="M14 32L19 29.5L23.5 31.5L28.5 28L34 31" fill="none" stroke="url(#${p}-fg2)" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>
    `,
  },

  'agent-dashboard': {
    palette: PAL_VIOLET_ASTRO,
    renderArtwork: (p) => `
      <path d="M24 24L13 14M24 24L35 14M24 24L13 34M24 24L35 34" stroke="url(#${p}-fg1)" stroke-width="1.5" stroke-linecap="round"/>
      <path d="M24 16L26.2 21.8L32 24L26.2 26.2L24 32L21.8 26.2L16 24L21.8 21.8Z" fill="url(#${p}-fg2)" stroke="#ffffff" stroke-width="1"/>
      <circle cx="13" cy="14" r="2.6" fill="#7dd3fc"/>
      <circle cx="35" cy="14" r="2.6" fill="#fde68a"/>
      <circle cx="13" cy="34" r="2.6" fill="#f472b6"/>
      <circle cx="35" cy="34" r="2.6" fill="#34d399"/>
    `,
  },

  'local-terminal': {
    palette: PAL_TITANIUM_SLATE,
    renderArtwork: (p) => `
      <rect x="9.5" y="11" width="29" height="26" rx="3.4" fill="#070e1a" fill-opacity="0.82" stroke="url(#${p}-fg1)" stroke-width="1.5"/>
      <line x1="9.5" y1="16.5" x2="38.5" y2="16.5" stroke="#60a5fa" stroke-opacity="0.45" stroke-width="1"/>
      <circle cx="13" cy="13.8" r="1.1" fill="#fb7185"/>
      <circle cx="16.5" cy="13.8" r="1.1" fill="#fbbf24"/>
      <circle cx="20" cy="13.8" r="1.1" fill="#34d399"/>
      <path d="M14.5 23L19.5 27L14.5 31" fill="none" stroke="#34d399" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/>
      <line x1="22.5" y1="31" x2="31.5" y2="31" stroke="#38bdf8" stroke-width="2.1" stroke-linecap="round"/>
    `,
  },

  'upstream-rt-workbench': {
    palette: PAL_PRISM_CYAN,
    renderArtwork: (p) => `
      <polygon points="24,10 37,33 11,33" fill="none" stroke="url(#${p}-fg1)" stroke-width="1.7" stroke-linejoin="round"/>
      <line x1="8" y1="24" x2="18.5" y2="21.5" stroke="#fde68a" stroke-width="1.8" stroke-linecap="round"/>
      <line x1="29.5" y1="20.5" x2="40" y2="16" stroke="#38bdf8" stroke-width="1.6" stroke-linecap="round"/>
      <line x1="30.5" y1="23.5" x2="40.5" y2="24" stroke="#34d399" stroke-width="1.6" stroke-linecap="round"/>
      <line x1="29.5" y1="26.5" x2="40" y2="32" stroke="#f472b6" stroke-width="1.6" stroke-linecap="round"/>
      <circle cx="24" cy="24" r="3" fill="url(#${p}-fg2)"/>
    `,
  },

  'upstream-dynamics-workbench': {
    palette: PAL_VIOLET_ASTRO,
    renderArtwork: (p) => `
      <ellipse cx="24" cy="24" rx="14.5" ry="7.2" transform="rotate(-26 24 24)" fill="none" stroke="url(#${p}-fg1)" stroke-width="1.7"/>
      <ellipse cx="24" cy="24" rx="12.2" ry="5.5" transform="rotate(34 24 24)" fill="none" stroke="url(#${p}-fg2)" stroke-width="1.4" stroke-dasharray="2.4 2"/>
      <circle cx="24" cy="24" r="3.4" fill="#fde68a" stroke="#ffffff" stroke-width="1"/>
      <circle cx="35.2" cy="18.2" r="2.1" fill="#38bdf8"/>
      <circle cx="13.6" cy="29.4" r="1.8" fill="#f472b6"/>
    `,
  },

  'local-data-browser': {
    palette: PAL_PRISM_CYAN,
    renderArtwork: (p) => `
      <path d="M11 16.5A2.5 2.5 0 0 1 13.5 14h6.2l2.6 2.8h12.2A2.5 2.5 0 0 1 37 19.3v13.2A2.5 2.5 0 0 1 34.5 35h-21A2.5 2.5 0 0 1 11 32.5v-16Z" fill="none" stroke="url(#${p}-fg1)" stroke-width="1.8" stroke-linejoin="round"/>
      <line x1="16" y1="23" x2="29" y2="23" stroke="#7dd3fc" stroke-width="1.6" stroke-linecap="round"/>
      <line x1="16" y1="27.5" x2="25" y2="27.5" stroke="#34d399" stroke-width="1.6" stroke-linecap="round"/>
      <circle cx="31.5" cy="28" r="2.4" fill="url(#${p}-fg2)"/>
    `,
  },
};

export const SCIENCE_LAB_GLASS_IDS: readonly string[] = Object.keys(LAB_GLASS_SPECS);

/**
 * Pre-rendered map of all 68 Science Lab glossy prismatic-glass SVG icons
 * at default 28x28 size, with globally unique `hslab-<id>-...` `<defs>` IDs.
 */
export const LAB_GLASS_ICONS: Readonly<Record<string, string>> = Object.freeze(
  Object.fromEntries(
    Object.entries(LAB_GLASS_SPECS).map(([id, spec]) => [id, buildGlassLabSvg(id, spec, 28)]),
  ),
);

let labIconInstanceSeq = 0;

/**
 * Returns the bespoke glossy prismatic-glass SVG icon for a Science Lab ID,
 * scaled to `size` px, or `null` if the ID is not a Science Lab (e.g. a Dual-Engine Toolkit),
 * allowing clean composition with toolkit icon lookup or fallback sprite icons.
 * Every invocation appends a unique instance token (`-i<seq>`) so multiple DOM
 * mounts of the same lab icon (including inside `hidden` / `display: none`
 * containers or across repeated sections) never collide on `url(#...)` resolution.
 */
export function getLabGlassIcon(id: string, size = 28, scope?: string): string | null {
  if (!Object.prototype.hasOwnProperty.call(LAB_GLASS_SPECS, id)) return null;
  const spec = LAB_GLASS_SPECS[id];
  const safeSize = Number.isFinite(size) && size > 0 ? Math.round(size) : 28;
  const safeScope = scope ? scope.replace(/[^a-zA-Z0-9_-]/g, '') : '';
  const instanceScope = safeScope ? `${safeScope}-i${++labIconInstanceSeq}` : `i${++labIconInstanceSeq}`;
  return buildGlassLabSvg(id, spec, safeSize, instanceScope);
}
