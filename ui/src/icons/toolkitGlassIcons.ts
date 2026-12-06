/**
 * HaloSight Glossy Prismatic-Glass Icon System — Pack I3 (ALL 30 Dual-Engine Toolkits).
 *
 * Every one of HaloSight's 30 registered Dual-Engine Toolkits receives a bespoke,
 * storytelling glossy liquid-glass SVG emblem crafted to match HaloSight's master
 * prismatic halo aesthetic:
 *  - Sculpted 48x48 liquid-glass squircle chassis with multi-stop cosmic gradients
 *  - Crisp top specular glass rim and curved dome highlight (luminous in Dark & Light themes)
 *  - Intricate astrophysical foreground art depicting the physics of each code
 *  - Strictly globally unique SVG <defs> IDs prefixed `hstk-<slug>-...` so all 30
 *    icons render simultaneously with zero gradient or clip-path collisions.
 */

export type ToolkitGlassIconId =
  | 'prospector'
  | 'cloudy'
  | 'trident-yt'
  | 'galfit'
  | 'voigtfit'
  | 'vpfit'
  | 'ppxf'
  | 'radex'
  | 'eazy-sextractor'
  | 'pyneb'
  | 'cigale'
  | 'enzo-grackle'
  | 'ramses'
  | 'camb-class'
  | 'lenstronomy'
  | 'xspec'
  | 'skirt'
  | 'emcee-dynesty'
  | 'arepo-sublink'
  | 'bagpipes'
  | 'rockstar'
  | 'pynbody-tangos'
  | 'galpy-gala'
  | 'galax'
  | 'colossus'
  | 'halotools'
  | 'halox'
  | 'rebound'
  | 'athena'
  | 'phoebe'
  | 'gizmo-fire'
  | 'mesa'
  | 'msaexp'
  | 'grizli'
  | 'swift'
  | 'rbcodes'
  | 'pyigm'
  | 'pianistpy'
  | 'powderday'
  | 'linetools'
  | 'rascas'
  | 'smart'
  | 'galapy'
  | 'thor'
  | 'dsps'
  | 'agama'
  | 'yt-workbench';

interface GlassPalette {
  readonly bg0: string;
  readonly bg1: string;
  readonly bg2: string;
  readonly glow: string;
  readonly rim0: string;
  readonly rim1: string;
  readonly bounce: string;
}

/**
 * Shared liquid-glass squircle chassis builder.
 * Every ID is scoped by `hstk-${slug}-...` to guarantee zero cross-icon collisions.
 */
function buildGlassIcon(
  slug: ToolkitGlassIconId,
  palette: GlassPalette,
  extraDefs: string,
  foreground: string,
): string {
  const p = `hstk-${slug}`;
  return [
    `<svg class="hs-tk-glass-svg" viewBox="0 0 48 48" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false">`,
    `<defs>`,
    `<linearGradient id="${p}-bg" x1="6" y1="3" x2="42" y2="45" gradientUnits="userSpaceOnUse">`,
    `<stop offset="0%" stop-color="${palette.bg0}"/>`,
    `<stop offset="52%" stop-color="${palette.bg1}"/>`,
    `<stop offset="100%" stop-color="${palette.bg2}"/>`,
    `</linearGradient>`,
    `<radialGradient id="${p}-glow" cx="0.5" cy="0.56" r="0.56">`,
    `<stop offset="0%" stop-color="${palette.glow}" stop-opacity="0.52"/>`,
    `<stop offset="62%" stop-color="${palette.glow}" stop-opacity="0.14"/>`,
    `<stop offset="100%" stop-color="${palette.glow}" stop-opacity="0"/>`,
    `</radialGradient>`,
    `<linearGradient id="${p}-rim" x1="8" y1="2" x2="40" y2="46" gradientUnits="userSpaceOnUse">`,
    `<stop offset="0%" stop-color="#ffffff" stop-opacity="0.72"/>`,
    `<stop offset="28%" stop-color="${palette.rim0}" stop-opacity="0.55"/>`,
    `<stop offset="72%" stop-color="${palette.rim1}" stop-opacity="0.34"/>`,
    `<stop offset="100%" stop-color="${palette.bounce}" stop-opacity="0.62"/>`,
    `</linearGradient>`,
    `<linearGradient id="${p}-spec" x1="24" y1="3" x2="24" y2="23" gradientUnits="userSpaceOnUse">`,
    `<stop offset="0%" stop-color="#ffffff" stop-opacity="0.52"/>`,
    `<stop offset="48%" stop-color="#ffffff" stop-opacity="0.14"/>`,
    `<stop offset="100%" stop-color="#ffffff" stop-opacity="0"/>`,
    `</linearGradient>`,
    `<linearGradient id="${p}-bounce" x1="12" y1="45" x2="36" y2="33" gradientUnits="userSpaceOnUse">`,
    `<stop offset="0%" stop-color="${palette.bounce}" stop-opacity="0.46"/>`,
    `<stop offset="100%" stop-color="${palette.bounce}" stop-opacity="0"/>`,
    `</linearGradient>`,
    `<clipPath id="${p}-clip">`,
    `<rect x="0" y="0" width="48" height="48" rx="12.5"/>`,
    `</clipPath>`,
    extraDefs,
    `</defs>`,
    `<g clip-path="url(#${p}-clip)">`,
    `<rect class="hs-glass-base" x="0" y="0" width="48" height="48" rx="12.5" fill="url(#${p}-bg)"/>`,
    `<rect x="0" y="0" width="48" height="48" rx="12.5" fill="url(#${p}-glow)"/>`,
    `<ellipse cx="24" cy="44" rx="18" ry="6.5" fill="url(#${p}-bounce)"/>`,
    foreground,
    `<path class="hs-glass-sheen" d="M2 12C2 5.6 6.8 1.5 13 1.5H35C41.2 1.5 46 5.6 46 12V16C38.6 20.0 31.6 21.6 24 21.6C16.4 21.6 9.4 20.0 2 16V12Z" fill="url(#${p}-spec)"/>`,
    `<path class="hs-glass-sheen" d="M11.5 2.4H36.5" stroke="#ffffff" stroke-opacity="0.65" stroke-width="1.05" stroke-linecap="round"/>`,
    `</g>`,
    `<rect class="hs-glass-rim" x="0.65" y="0.65" width="46.7" height="46.7" rx="11.85" stroke="url(#${p}-rim)" stroke-width="1.25"/>`,
    `</svg>`,
  ].join('');
}

export const TOOLKIT_GLASS_ICONS: Readonly<Record<ToolkitGlassIconId, string>> = {
  // 1. Prospector — Panchromatic Bayesian SED & Photometric Filters
  prospector: buildGlassIcon(
    'prospector',
    {
      bg0: '#192a5e',
      bg1: '#0e1738',
      bg2: '#070b1e',
      glow: '#38bdf8',
      rim0: '#7dd3fc',
      rim1: '#f59e0b',
      bounce: '#38bdf8',
    },
    `<linearGradient id="hstk-prospector-sed" x1="8" y1="30" x2="40" y2="18" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#60a5fa"/>
      <stop offset="48%" stop-color="#38bdf8"/>
      <stop offset="78%" stop-color="#fbbf24"/>
      <stop offset="100%" stop-color="#f97316"/>
    </linearGradient>
    <linearGradient id="hstk-prospector-band" x1="24" y1="15" x2="24" y2="37" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#38bdf8" stop-opacity="0.34"/>
      <stop offset="100%" stop-color="#f59e0b" stop-opacity="0.04"/>
    </linearGradient>`,
    `<path d="M8.5 34.5C12.2 28.5 14.5 17 18.8 17C22.4 17 24.4 23.2 28.5 22.2C32.4 21.2 35.2 26.8 39.5 30.8V36.5H8.5V34.5Z" fill="url(#hstk-prospector-band)"/>
     <path d="M8.5 34.5C12.2 28.5 14.5 17 18.8 17C22.4 17 24.4 23.2 28.5 22.2C32.4 21.2 35.2 26.8 39.5 30.8" stroke="url(#hstk-prospector-sed)" stroke-width="2.3" stroke-linecap="round"/>
     <path d="M8.5 31.2C12.4 25.6 14.8 14.8 18.8 14.8C22.5 14.8 24.8 20.6 28.5 19.8C32.6 19 35.4 24.4 39.5 28.2" stroke="#bae6fd" stroke-opacity="0.45" stroke-width="1" stroke-dasharray="2 2"/>
     <polygon points="14,22 16.4,24.4 14,26.8 11.6,24.4" fill="#93c5fd" stroke="#ffffff" stroke-width="0.7"/>
     <polygon points="19.5,14.8 22,17.3 19.5,19.8 17,17.3" fill="#38bdf8" stroke="#ffffff" stroke-width="0.75"/>
     <polygon points="28.5,19.7 31,22.2 28.5,24.7 26,22.2" fill="#fbbf24" stroke="#ffffff" stroke-width="0.75"/>
     <polygon points="35.6,25.5 38,27.9 35.6,30.3 33.2,27.9" fill="#fb923c" stroke="#ffffff" stroke-width="0.7"/>`,
  ),

  // 2. CLOUDY — Stratified Photoionization Shells & Ionizing UV Beam
  cloudy: buildGlassIcon(
    'cloudy',
    {
      bg0: '#143356',
      bg1: '#0d1d38',
      bg2: '#070f21',
      glow: '#22d3ee',
      rim0: '#67e8f9',
      rim1: '#a855f7',
      bounce: '#38bdf8',
    },
    `<radialGradient id="hstk-cloudy-shell" cx="0.62" cy="0.54" r="0.44">
      <stop offset="0%" stop-color="#f0abfc" stop-opacity="0.95"/>
      <stop offset="40%" stop-color="#38bdf8" stop-opacity="0.62"/>
      <stop offset="78%" stop-color="#22d3ee" stop-opacity="0.28"/>
      <stop offset="100%" stop-color="#0ea5e9" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="hstk-cloudy-beam" x1="6" y1="24" x2="27" y2="24" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#fde68a"/>
      <stop offset="60%" stop-color="#67e8f9"/>
      <stop offset="100%" stop-color="#c084fc" stop-opacity="0.1"/>
    </linearGradient>`,
    `<circle cx="29.5" cy="25.5" r="12.5" fill="url(#hstk-cloudy-shell)"/>
     <circle cx="29.5" cy="25.5" r="10.2" stroke="#67e8f9" stroke-opacity="0.65" stroke-width="1.2" stroke-dasharray="3.2 2"/>
     <circle cx="29.5" cy="25.5" r="6.3" stroke="#e879f9" stroke-opacity="0.85" stroke-width="1.35"/>
     <circle cx="29.5" cy="25.5" r="2.7" fill="#ffffff" fill-opacity="0.92"/>
     <path d="M7.5 25.5L26.5 25.5" stroke="url(#hstk-cloudy-beam)" stroke-width="2.4" stroke-linecap="round"/>
     <path d="M9 21L22.5 23.8M9 30L22.5 27.2" stroke="#bae6fd" stroke-opacity="0.6" stroke-width="1.15" stroke-linecap="round"/>
     <circle cx="9.2" cy="25.5" r="2.5" fill="#fef08a"/>`,
  ),

  // 3. Trident — Synthetic Quasar Absorption Ray Piercing a CGM Halo
  'trident-yt': buildGlassIcon(
    'trident-yt',
    {
      bg0: '#132f55',
      bg1: '#0c1c36',
      bg2: '#070e1d',
      glow: '#38bdf8',
      rim0: '#7dd3fc',
      rim1: '#2dd4bf',
      bounce: '#22d3ee',
    },
    `<radialGradient id="hstk-trident-yt-halo" cx="0.5" cy="0.5" r="0.5">
      <stop offset="0%" stop-color="#2dd4bf" stop-opacity="0.72"/>
      <stop offset="52%" stop-color="#0ea5e9" stop-opacity="0.34"/>
      <stop offset="100%" stop-color="#0284c7" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="hstk-trident-yt-ray" x1="7" y1="34" x2="41" y2="14" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#fde047"/>
      <stop offset="50%" stop-color="#ffffff"/>
      <stop offset="100%" stop-color="#67e8f9"/>
    </linearGradient>`,
    `<circle cx="24" cy="24.5" r="13.5" fill="url(#hstk-trident-yt-halo)"/>
     <circle cx="24" cy="24.5" r="10.5" stroke="#5eead4" stroke-opacity="0.48" stroke-width="1.15"/>
     <circle cx="24" cy="24.5" r="4.2" fill="#e0f2fe" fill-opacity="0.24" stroke="#bae6fd" stroke-width="1.1"/>
     <line x1="8" y1="34" x2="39.5" y2="15" stroke="url(#hstk-trident-yt-ray)" stroke-width="2.1" stroke-linecap="round"/>
     <path d="M29.5 34.5H33L34.4 39L35.8 34.5H40" stroke="#67e8f9" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"/>
     <circle cx="9.2" cy="33.3" r="2.6" fill="#fef08a" stroke="#ffffff" stroke-width="0.75"/>
     <circle cx="21.4" cy="25.9" r="1.7" fill="#2dd4bf"/>
     <circle cx="27.3" cy="22.4" r="1.7" fill="#38bdf8"/>`,
  ),

  // 4. GALFIT — 2D Parametric Sérsic Surface Brightness Isophotes
  galfit: buildGlassIcon(
    'galfit',
    {
      bg0: '#2e1d5c',
      bg1: '#1a113b',
      bg2: '#0c0820',
      glow: '#c084fc',
      rim0: '#e9d5ff',
      rim1: '#f472b6',
      bounce: '#a855f7',
    },
    `<radialGradient id="hstk-galfit-bulge" cx="0.5" cy="0.5" r="0.5">
      <stop offset="0%" stop-color="#ffffff"/>
      <stop offset="40%" stop-color="#f9a8d4" stop-opacity="0.88"/>
      <stop offset="100%" stop-color="#a855f7" stop-opacity="0"/>
    </radialGradient>`,
    `<g transform="rotate(-26 24 24.5)">
      <ellipse cx="24" cy="24.5" rx="15.2" ry="8.4" stroke="#c084fc" stroke-opacity="0.55" stroke-width="1.25"/>
      <ellipse cx="24" cy="24.5" rx="10.8" ry="5.9" stroke="#e879f9" stroke-opacity="0.78" stroke-width="1.35"/>
      <ellipse cx="24" cy="24.5" rx="6.4" ry="3.5" stroke="#fbcfe8" stroke-width="1.35"/>
      <circle cx="24" cy="24.5" r="4.8" fill="url(#hstk-galfit-bulge)"/>
     </g>
     <path d="M24 10V13.2M24 35.8V39M9.5 24.5H12.7M35.3 24.5H38.5" stroke="#f5d0fe" stroke-opacity="0.78" stroke-width="1.25" stroke-linecap="round"/>`,
  ),

  // 5. VPFIT — Multi-Component Voigt Absorption Profile
  vpfit: buildGlassIcon(
    'vpfit',
    {
      bg0: '#10374c',
      bg1: '#0a2133',
      bg2: '#06111e',
      glow: '#2dd4bf',
      rim0: '#99f6e4',
      rim1: '#38bdf8',
      bounce: '#14b8a6',
    },
    `<linearGradient id="hstk-vpfit-line" x1="7" y1="16" x2="41" y2="36" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#99f6e4"/>
      <stop offset="50%" stop-color="#22d3ee"/>
      <stop offset="100%" stop-color="#38bdf8"/>
    </linearGradient>
    <linearGradient id="hstk-vpfit-fill" x1="24" y1="16" x2="24" y2="37" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#22d3ee" stop-opacity="0.06"/>
      <stop offset="100%" stop-color="#2dd4bf" stop-opacity="0.34"/>
    </linearGradient>`,
    `<line x1="8" y1="16.5" x2="40" y2="16.5" stroke="#e2e8f0" stroke-opacity="0.35" stroke-width="1" stroke-dasharray="2.5 2"/>
     <path d="M8 16.5H13.2C15.8 16.5 17 35.5 20.6 35.5C23.2 35.5 24.2 24.5 26.2 24.5C28.2 24.5 29.2 31.8 31.8 31.8C34.4 31.8 35.4 16.5 37.6 16.5H40" fill="url(#hstk-vpfit-fill)" stroke="url(#hstk-vpfit-line)" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>
     <path d="M13.8 16.5C16.2 16.5 17.5 33 20.6 33C23.5 33 24.8 16.5 27.2 16.5" stroke="#fde047" stroke-opacity="0.65" stroke-width="1.1" stroke-dasharray="2 2"/>
     <line x1="20.6" y1="12" x2="20.6" y2="15" stroke="#fde047" stroke-width="1.5" stroke-linecap="round"/>
     <line x1="31.8" y1="12.8" x2="31.8" y2="15" stroke="#67e8f9" stroke-width="1.5" stroke-linecap="round"/>`,
  ),

  // 6. pPXF — Stellar Kinematics Bipolar Velocity Field & LOSVD
  ppxf: buildGlassIcon(
    'ppxf',
    {
      bg0: '#252256',
      bg1: '#151435',
      bg2: '#09091c',
      glow: '#818cf8',
      rim0: '#93c5fd',
      rim1: '#fb7185',
      bounce: '#6366f1',
    },
    `<linearGradient id="hstk-ppxf-vel" x1="10" y1="14" x2="38" y2="34" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#38bdf8"/>
      <stop offset="50%" stop-color="#e2e8f0"/>
      <stop offset="100%" stop-color="#fb7185"/>
    </linearGradient>`,
    `<ellipse cx="24" cy="24" rx="14.5" ry="11.5" fill="url(#hstk-ppxf-vel)" fill-opacity="0.24" stroke="url(#hstk-ppxf-vel)" stroke-width="1.5"/>
     <path d="M12.5 29.5C17 29.5 19.2 14.5 24 14.5C28.8 14.5 31 29.5 35.5 29.5" stroke="#ffffff" stroke-width="2.1" stroke-linecap="round"/>
     <path d="M15.5 29.5C19 29.5 21 18.8 24 18.8C27 18.8 29 29.5 32.5 29.5" stroke="#93c5fd" stroke-opacity="0.7" stroke-width="1.2" stroke-dasharray="2.2 1.8"/>
     <circle cx="15.5" cy="21" r="2.2" fill="#38bdf8"/>
     <circle cx="32.5" cy="21" r="2.2" fill="#fb7185"/>`,
  ),

  // 7. RADEX / DESPOTIC — Non-LTE Molecular Rotational Ladder (CO SLED)
  radex: buildGlassIcon(
    'radex',
    {
      bg0: '#163547',
      bg1: '#0c2030',
      bg2: '#06101a',
      glow: '#fbbf24',
      rim0: '#fde68a',
      rim1: '#38bdf8',
      bounce: '#f59e0b',
    },
    `<linearGradient id="hstk-radex-lvl" x1="10" y1="36" x2="38" y2="12" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#38bdf8"/>
      <stop offset="55%" stop-color="#fbbf24"/>
      <stop offset="100%" stop-color="#fb7185"/>
    </linearGradient>`,
    `<path d="M10 35H22M14 29H27M18 23H32M22 17H37" stroke="url(#hstk-radex-lvl)" stroke-width="2.1" stroke-linecap="round"/>
     <path d="M29.5 17V22M25.5 23V28M20.5 29V34" stroke="#fef08a" stroke-width="1.4" stroke-linecap="round"/>
     <circle cx="13.5" cy="15.5" r="3" fill="#38bdf8" stroke="#ffffff" stroke-width="0.8"/>
     <circle cx="19" cy="13" r="2.2" fill="#fbbf24" stroke="#ffffff" stroke-width="0.75"/>
     <line x1="15.8" y1="14.5" x2="17.2" y2="13.8" stroke="#ffffff" stroke-width="1.3"/>`,
  ),

  // 8. EAZY + SExtractor — Kron Source Ellipses & Photometric Redshift P(z)
  'eazy-sextractor': buildGlassIcon(
    'eazy-sextractor',
    {
      bg0: '#17384d',
      bg1: '#0d2233',
      bg2: '#07111d',
      glow: '#34d399',
      rim0: '#6ee7b7',
      rim1: '#38bdf8',
      bounce: '#10b981',
    },
    `<linearGradient id="hstk-eazy-sextractor-pz" x1="10" y1="36" x2="38" y2="14" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#34d399"/>
      <stop offset="60%" stop-color="#67e8f9"/>
      <stop offset="100%" stop-color="#fde047"/>
    </linearGradient>`,
    `<ellipse cx="16.5" cy="20" rx="6.2" ry="3.8" transform="rotate(-24 16.5 20)" stroke="#6ee7b7" stroke-width="1.35" stroke-dasharray="2.5 1.8"/>
     <circle cx="16.5" cy="20" r="2.1" fill="#a7f3d0"/>
     <ellipse cx="32.5" cy="18.5" rx="4.6" ry="3" transform="rotate(20 32.5 18.5)" stroke="#67e8f9" stroke-width="1.25"/>
     <circle cx="32.5" cy="18.5" r="1.6" fill="#e0f2fe"/>
     <path d="M9.5 36.5H17C20.5 36.5 22.8 22.5 26 22.5C29.2 22.5 30.8 36.5 34.5 36.5H39" stroke="url(#hstk-eazy-sextractor-pz)" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>
     <circle cx="26" cy="22.5" r="2.1" fill="#fde047"/>`,
  ),

  // 9. PyNeb — Forbidden Nebular Emission Transitions ([O III] 5007/4363)
  pyneb: buildGlassIcon(
    'pyneb',
    {
      bg0: '#0f3c42',
      bg1: '#0a252c',
      bg2: '#051318',
      glow: '#2dd4bf',
      rim0: '#5eead4',
      rim1: '#34d399',
      bounce: '#10b981',
    },
    `<linearGradient id="hstk-pyneb-em" x1="12" y1="12" x2="36" y2="36" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#a7f3d0"/>
      <stop offset="50%" stop-color="#2dd4bf"/>
      <stop offset="100%" stop-color="#38bdf8"/>
    </linearGradient>`,
    `<line x1="11" y1="14" x2="37" y2="14" stroke="#99f6e4" stroke-width="1.8" stroke-linecap="round"/>
     <line x1="11" y1="24.5" x2="37" y2="24.5" stroke="#34d399" stroke-width="1.8" stroke-linecap="round"/>
     <line x1="11" y1="35" x2="37" y2="35" stroke="#38bdf8" stroke-width="1.8" stroke-linecap="round"/>
     <path d="M17.5 14.8V33.6M17.5 33.6L15 30.8M17.5 33.6L20 30.8" stroke="#67e8f9" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"/>
     <path d="M26 14.8V23.2M26 23.2L23.8 20.8M26 23.2L28.2 20.8" stroke="#fde047" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"/>
     <path d="M32 25.3V33.6M32 33.6L29.8 31.2M32 33.6L34.2 31.2" stroke="url(#hstk-pyneb-em)" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"/>`,
  ),

  // 10. CIGALE — UV-to-Radio Dual-Hump Energy-Balance SED
  cigale: buildGlassIcon(
    'cigale',
    {
      bg0: '#3c2142',
      bg1: '#23132c',
      bg2: '#110917',
      glow: '#f97316',
      rim0: '#fde047',
      rim1: '#f472b6',
      bounce: '#fb923c',
    },
    `<linearGradient id="hstk-cigale-sed" x1="8" y1="34" x2="40" y2="18" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#60a5fa"/>
      <stop offset="44%" stop-color="#f472b6"/>
      <stop offset="76%" stop-color="#fb923c"/>
      <stop offset="100%" stop-color="#ef4444"/>
    </linearGradient>`,
    `<path d="M8.5 35.5C11.5 35.5 13 18.5 17 18.5C20.6 18.5 21.8 29.8 25 29.8C28.6 29.8 29.8 17 33.8 17C37 17 38 30.5 40 34.5" stroke="url(#hstk-cigale-sed)" stroke-width="2.3" stroke-linecap="round"/>
     <path d="M18.2 15.8C22 12 28.2 11.8 32 14.8" stroke="#fde68a" stroke-width="1.35" stroke-linecap="round" stroke-dasharray="2.4 1.8"/>
     <path d="M30.2 15.4L32.6 15.1L31.7 12.9" stroke="#fde68a" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"/>
     <circle cx="17" cy="18.5" r="2.2" fill="#93c5fd"/>
     <circle cx="33.8" cy="17" r="2.2" fill="#fb923c"/>`,
  ),

  // 11. Enzo / Grackle — Nested AMR Grid & Radiative Cooling Core
  'enzo-grackle': buildGlassIcon(
    'enzo-grackle',
    {
      bg0: '#163754',
      bg1: '#0d2036',
      bg2: '#07101e',
      glow: '#38bdf8',
      rim0: '#7dd3fc',
      rim1: '#34d399',
      bounce: '#0ea5e9',
    },
    `<radialGradient id="hstk-enzo-grackle-core" cx="0.5" cy="0.5" r="0.5">
      <stop offset="0%" stop-color="#fef08a"/>
      <stop offset="55%" stop-color="#38bdf8" stop-opacity="0.75"/>
      <stop offset="100%" stop-color="#0284c7" stop-opacity="0"/>
    </radialGradient>`,
    `<rect x="10" y="10.5" width="28" height="28" rx="3" stroke="#7dd3fc" stroke-opacity="0.52" stroke-width="1.25"/>
     <line x1="24" y1="10.5" x2="24" y2="38.5" stroke="#7dd3fc" stroke-opacity="0.35" stroke-width="1"/>
     <line x1="10" y1="24.5" x2="38" y2="24.5" stroke="#7dd3fc" stroke-opacity="0.35" stroke-width="1"/>
     <rect x="17" y="17.5" width="14" height="14" rx="2" stroke="#34d399" stroke-opacity="0.88" stroke-width="1.35"/>
     <rect x="20.8" y="21.3" width="6.4" height="6.4" rx="1.2" stroke="#fde047" stroke-width="1.3"/>
     <circle cx="24" cy="24.5" r="4.6" fill="url(#hstk-enzo-grackle-core)"/>`,
  ),

  // 12. RAMSES / Pymses — Octree Mesh Subdivision & Radiation Transport
  ramses: buildGlassIcon(
    'ramses',
    {
      bg0: '#2b2459',
      bg1: '#181438',
      bg2: '#0b091e',
      glow: '#a78bfa',
      rim0: '#c4b5fd',
      rim1: '#38bdf8',
      bounce: '#8b5cf6',
    },
    `<linearGradient id="hstk-ramses-cube" x1="11" y1="10" x2="37" y2="38" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#e0e7ff"/>
      <stop offset="50%" stop-color="#a78bfa"/>
      <stop offset="100%" stop-color="#38bdf8"/>
    </linearGradient>`,
    `<polygon points="24,10 36.5,17.2 36.5,31.8 24,39 11.5,31.8 11.5,17.2" fill="#8b5cf6" fill-opacity="0.16" stroke="url(#hstk-ramses-cube)" stroke-width="1.5" stroke-linejoin="round"/>
     <path d="M24 10V39M11.5 17.2L36.5 31.8M36.5 17.2L11.5 31.8" stroke="#c4b5fd" stroke-opacity="0.52" stroke-width="1.1"/>
     <polygon points="24,17.2 30.2,20.8 30.2,28.2 24,31.8 17.8,28.2 17.8,20.8" fill="#38bdf8" fill-opacity="0.22" stroke="#7dd3fc" stroke-width="1.25"/>
     <circle cx="24" cy="24.5" r="2.7" fill="#fef08a"/>`,
  ),

  // 13. CAMB / CLASS — CMB Acoustic Power Spectrum Peaks
  'camb-class': buildGlassIcon(
    'camb-class',
    {
      bg0: '#162d54',
      bg1: '#0d1b36',
      bg2: '#070e1f',
      glow: '#fbbf24',
      rim0: '#fde68a',
      rim1: '#60a5fa',
      bounce: '#f59e0b',
    },
    `<linearGradient id="hstk-camb-class-cl" x1="8" y1="34" x2="40" y2="14" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#60a5fa"/>
      <stop offset="38%" stop-color="#fde047"/>
      <stop offset="72%" stop-color="#fb923c"/>
      <stop offset="100%" stop-color="#f43f5e"/>
    </linearGradient>`,
    `<ellipse cx="24" cy="24.5" rx="15" ry="9.5" stroke="#93c5fd" stroke-opacity="0.34" stroke-width="1.1" stroke-dasharray="2.5 2"/>
     <path d="M8.5 33.5C11.2 33 12.6 31.5 14 27C15.8 21.2 17.2 13 19.2 13C21.2 13 22.3 29.8 24.4 29.8C26.4 29.8 27.3 20.5 29.2 20.5C31 20.5 32 30.8 33.8 30.8C35.4 30.8 36.2 25.4 37.6 25.4C38.6 25.4 39.2 31.2 40 33.5" stroke="url(#hstk-camb-class-cl)" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>
     <circle cx="19.2" cy="13" r="2.1" fill="#fef08a"/>`,
  ),

  // 14. lenstronomy — Strong Gravitational Lensing Einstein Ring & Quad Arcs
  lenstronomy: buildGlassIcon(
    'lenstronomy',
    {
      bg0: '#1b2a62',
      bg1: '#10183d',
      bg2: '#070b20',
      glow: '#38bdf8',
      rim0: '#bae6fd',
      rim1: '#c084fc',
      bounce: '#38bdf8',
    },
    `<radialGradient id="hstk-lenstronomy-lens" cx="0.5" cy="0.5" r="0.5">
      <stop offset="0%" stop-color="#fef08a"/>
      <stop offset="55%" stop-color="#f59e0b" stop-opacity="0.55"/>
      <stop offset="100%" stop-color="#f59e0b" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="hstk-lenstronomy-ring" x1="10" y1="10" x2="38" y2="38" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#67e8f9"/>
      <stop offset="50%" stop-color="#e0f2fe"/>
      <stop offset="100%" stop-color="#c084fc"/>
    </linearGradient>`,
    `<circle cx="24" cy="24.5" r="12.2" stroke="url(#hstk-lenstronomy-ring)" stroke-opacity="0.4" stroke-width="1.2" stroke-dasharray="3 2.2"/>
     <path d="M13.2 18.8A12.2 12.2 0 0 1 29.8 13.7" stroke="#67e8f9" stroke-width="2.6" stroke-linecap="round"/>
     <path d="M34.8 30.2A12.2 12.2 0 0 1 18.2 35.3" stroke="#a78bfa" stroke-width="2.6" stroke-linecap="round"/>
     <path d="M24 18.8C25.2 22.8 25.8 23.4 29.8 24.5C25.8 25.6 25.2 26.2 24 30.2C22.8 26.2 22.2 25.6 18.2 24.5C22.2 23.4 22.8 22.8 24 18.8Z" fill="url(#hstk-lenstronomy-lens)" stroke="#fde68a" stroke-width="0.9"/>
     <circle cx="24" cy="24.5" r="2.2" fill="#ffffff"/>`,
  ),

  // 15. XSPEC / Sherpa — High-Energy X-Ray Continuum & Fe K-alpha Line
  xspec: buildGlassIcon(
    'xspec',
    {
      bg0: '#271a59',
      bg1: '#150f36',
      bg2: '#09071b',
      glow: '#818cf8',
      rim0: '#a5b4fc',
      rim1: '#22d3ee',
      bounce: '#6366f1',
    },
    `<linearGradient id="hstk-xspec-pl" x1="8" y1="14" x2="40" y2="35" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#67e8f9"/>
      <stop offset="55%" stop-color="#818cf8"/>
      <stop offset="100%" stop-color="#e879f9"/>
    </linearGradient>`,
    `<path d="M8.5 34C11.2 22 14.5 18 19.5 21.2C23.5 23.8 26.5 25.5 28.4 26.2L30.4 13.5L32.4 27.8C35.2 29.4 37.5 31.2 40 33.4" stroke="url(#hstk-xspec-pl)" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>
     <circle cx="30.4" cy="13.5" r="2.4" fill="#67e8f9"/>
     <path d="M30.4 9.2V17.8M26.2 13.5H34.6" stroke="#ffffff" stroke-opacity="0.72" stroke-width="1" stroke-linecap="round"/>`,
  ),

  // 16. SKIRT / RADMC-3D — 3D Monte Carlo Dust Radiative Transfer
  skirt: buildGlassIcon(
    'skirt',
    {
      bg0: '#3b203a',
      bg1: '#231325',
      bg2: '#110814',
      glow: '#fb923c',
      rim0: '#fed7aa',
      rim1: '#f472b6',
      bounce: '#f97316',
    },
    `<linearGradient id="hstk-skirt-disk" x1="8" y1="24" x2="40" y2="24" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#f97316" stop-opacity="0.2"/>
      <stop offset="50%" stop-color="#fde047" stop-opacity="0.92"/>
      <stop offset="100%" stop-color="#f97316" stop-opacity="0.2"/>
    </linearGradient>`,
    `<ellipse cx="24" cy="26" rx="15.5" ry="5.5" fill="url(#hstk-skirt-disk)" fill-opacity="0.55" stroke="#fdba74" stroke-width="1.2"/>
     <ellipse cx="24" cy="26" rx="14" ry="1.9" fill="#1b0c1d" fill-opacity="0.88"/>
     <path d="M12.5 33.5L19.5 27L25.5 22.5L22.5 16.5L35 12" stroke="#fef08a" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
     <path d="M32.2 11.4L35.4 11.8L34.2 14.8" stroke="#fef08a" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
     <circle cx="25.5" cy="22.5" r="2" fill="#f472b6"/>
     <circle cx="22.5" cy="16.5" r="1.8" fill="#67e8f9"/>`,
  ),

  // 17. emcee / dynesty — MCMC Ensemble Walkers & Nested Posterior Contours
  'emcee-dynesty': buildGlassIcon(
    'emcee-dynesty',
    {
      bg0: '#14384e',
      bg1: '#0c2132',
      bg2: '#06111c',
      glow: '#22d3ee',
      rim0: '#67e8f9',
      rim1: '#a78bfa',
      bounce: '#38bdf8',
    },
    `<radialGradient id="hstk-emcee-dynesty-post" cx="0.54" cy="0.48" r="0.46">
      <stop offset="0%" stop-color="#fef08a" stop-opacity="0.92"/>
      <stop offset="48%" stop-color="#38bdf8" stop-opacity="0.55"/>
      <stop offset="100%" stop-color="#818cf8" stop-opacity="0"/>
    </radialGradient>`,
    `<g transform="rotate(-24 25 24)">
      <ellipse cx="25" cy="24" rx="13.2" ry="8.5" fill="url(#hstk-emcee-dynesty-post)" stroke="#67e8f9" stroke-opacity="0.65" stroke-width="1.25"/>
      <ellipse cx="25" cy="24" rx="8.4" ry="5.3" stroke="#a5f3fc" stroke-width="1.35"/>
      <ellipse cx="25" cy="24" rx="3.8" ry="2.4" fill="#fef08a" fill-opacity="0.82"/>
     </g>
     <path d="M9.5 34.5L14.5 29.5L18.5 30.8L22.8 25.4" stroke="#f472b6" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round"/>
     <path d="M37 14L33 18.8L30.2 18L26.8 22.8" stroke="#34d399" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round"/>`,
  ),

  // 18. AREPO / SubLink — Voronoi Moving Mesh & Halo Merger Tree
  'arepo-sublink': buildGlassIcon(
    'arepo-sublink',
    {
      bg0: '#123a4a',
      bg1: '#0a2230',
      bg2: '#05111a',
      glow: '#2dd4bf',
      rim0: '#5eead4',
      rim1: '#60a5fa',
      bounce: '#14b8a6',
    },
    `<linearGradient id="hstk-arepo-sublink-mesh" x1="9" y1="11" x2="39" y2="37" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#99f6e4"/>
      <stop offset="50%" stop-color="#38bdf8"/>
      <stop offset="100%" stop-color="#818cf8"/>
    </linearGradient>`,
    `<polygon points="24,11.5 34,17.5 31.5,29.5 20.5,33.5 12,24.5 15.5,14.5" fill="#2dd4bf" fill-opacity="0.16" stroke="url(#hstk-arepo-sublink-mesh)" stroke-width="1.4" stroke-linejoin="round"/>
     <path d="M24 11.5L24 23M34 17.5L24 23M31.5 29.5L24 23M20.5 33.5L24 23M12 24.5L24 23M15.5 14.5L24 23" stroke="#99f6e4" stroke-opacity="0.62" stroke-width="1.1"/>
     <circle cx="24" cy="23" r="3" fill="#fef08a"/>
     <circle cx="15.5" cy="14.5" r="1.7" fill="#5eead4"/>
     <circle cx="34" cy="17.5" r="1.7" fill="#67e8f9"/>
     <circle cx="20.5" cy="33.5" r="1.7" fill="#a5b4fc"/>`,
  ),

  // 19. Bagpipes — Bayesian Star Formation History & Quenching
  bagpipes: buildGlassIcon(
    'bagpipes',
    {
      bg0: '#2d2358',
      bg1: '#1a1438',
      bg2: '#0c091e',
      glow: '#f472b6',
      rim0: '#fbcfe8',
      rim1: '#60a5fa',
      bounce: '#ec4899',
    },
    `<linearGradient id="hstk-bagpipes-sfh" x1="8" y1="34" x2="39" y2="16" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#38bdf8"/>
      <stop offset="48%" stop-color="#f472b6"/>
      <stop offset="100%" stop-color="#fbbf24"/>
    </linearGradient>
    <linearGradient id="hstk-bagpipes-area" x1="24" y1="15" x2="24" y2="36" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#f472b6" stop-opacity="0.38"/>
      <stop offset="100%" stop-color="#60a5fa" stop-opacity="0.04"/>
    </linearGradient>`,
    `<path d="M9 35.5C13 35 15.5 16 21 16C25.8 16 28 24 31.8 29.2C34.2 32.5 36.8 34.4 39.5 35V36.5H9V35.5Z" fill="url(#hstk-bagpipes-area)"/>
     <path d="M9 35.5C13 35 15.5 16 21 16C25.8 16 28 24 31.8 29.2C34.2 32.5 36.8 34.4 39.5 35" stroke="url(#hstk-bagpipes-sfh)" stroke-width="2.25" stroke-linecap="round"/>
     <circle cx="21" cy="16" r="2.5" fill="#93c5fd" stroke="#ffffff" stroke-width="0.75"/>
     <circle cx="28.5" cy="24.5" r="1.9" fill="#f9a8d4"/>
     <circle cx="35.5" cy="33" r="1.8" fill="#fde047"/>`,
  ),

  // 20. ROCKSTAR / Consistent-Trees — 6D Phase-Space Halo & Subhalo Finder
  rockstar: buildGlassIcon(
    'rockstar',
    {
      bg0: '#1f285a',
      bg1: '#121738',
      bg2: '#080b1e',
      glow: '#a78bfa',
      rim0: '#ddd6fe',
      rim1: '#38bdf8',
      bounce: '#818cf8',
    },
    `<radialGradient id="hstk-rockstar-host" cx="0.5" cy="0.5" r="0.5">
      <stop offset="0%" stop-color="#c4b5fd" stop-opacity="0.78"/>
      <stop offset="65%" stop-color="#6366f1" stop-opacity="0.22"/>
      <stop offset="100%" stop-color="#4f46e5" stop-opacity="0"/>
    </radialGradient>`,
    `<circle cx="24" cy="24.5" r="13.5" fill="url(#hstk-rockstar-host)" stroke="#a5b4fc" stroke-opacity="0.58" stroke-width="1.25"/>
     <line x1="24" y1="24.5" x2="15" y2="16.5" stroke="#67e8f9" stroke-width="1.25"/>
     <line x1="24" y1="24.5" x2="33.5" y2="18.5" stroke="#67e8f9" stroke-width="1.25"/>
     <line x1="24" y1="24.5" x2="31" y2="33" stroke="#c4b5fd" stroke-width="1.25"/>
     <line x1="24" y1="24.5" x2="14.5" y2="31.5" stroke="#c4b5fd" stroke-width="1.25"/>
     <circle cx="24" cy="24.5" r="3.6" fill="#fef08a" stroke="#ffffff" stroke-width="0.8"/>
     <circle cx="15" cy="16.5" r="2.3" fill="#67e8f9"/>
     <circle cx="33.5" cy="18.5" r="2.1" fill="#a78bfa"/>
     <circle cx="31" cy="33" r="2" fill="#34d399"/>
     <circle cx="14.5" cy="31.5" r="1.8" fill="#f472b6"/>`,
  ),

  // 21. pynbody / Tangos — Face-On/Edge-On Aligned Halo Disk & Rotation Curve
  'pynbody-tangos': buildGlassIcon(
    'pynbody-tangos',
    {
      bg0: '#163556',
      bg1: '#0c1f38',
      bg2: '#06101f',
      glow: '#38bdf8',
      rim0: '#bae6fd',
      rim1: '#2dd4bf',
      bounce: '#0ea5e9',
    },
    `<linearGradient id="hstk-pynbody-tangos-disk" x1="10" y1="22" x2="38" y2="26" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#38bdf8"/>
      <stop offset="50%" stop-color="#ffffff"/>
      <stop offset="100%" stop-color="#2dd4bf"/>
    </linearGradient>`,
    `<line x1="24" y1="10.5" x2="24" y2="38.5" stroke="#7dd3fc" stroke-opacity="0.52" stroke-width="1.15" stroke-dasharray="2.5 2"/>
     <ellipse cx="24" cy="24.5" rx="15" ry="5.4" fill="url(#hstk-pynbody-tangos-disk)" fill-opacity="0.28" stroke="url(#hstk-pynbody-tangos-disk)" stroke-width="1.6"/>
     <circle cx="24" cy="24.5" r="3.2" fill="#fef08a"/>
     <path d="M12.5 34.5C16.5 29.8 22 28.8 36 29.6" stroke="#5eead4" stroke-width="1.75" stroke-linecap="round"/>`,
  ),

  // 22. galpy / gala — Galactic Potential & Precessing Rosette Orbits
  'galpy-gala': buildGlassIcon(
    'galpy-gala',
    {
      bg0: '#1e285b',
      bg1: '#12183a',
      bg2: '#080b1f',
      glow: '#60a5fa',
      rim0: '#bfdbfe',
      rim1: '#f472b6',
      bounce: '#6366f1',
    },
    `<linearGradient id="hstk-galpy-gala-orb" x1="10" y1="12" x2="38" y2="36" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#67e8f9"/>
      <stop offset="50%" stop-color="#a78bfa"/>
      <stop offset="100%" stop-color="#f472b6"/>
    </linearGradient>`,
    `<ellipse cx="24" cy="24.5" rx="14.5" ry="6.2" transform="rotate(0 24 24.5)" stroke="url(#hstk-galpy-gala-orb)" stroke-opacity="0.82" stroke-width="1.35"/>
     <ellipse cx="24" cy="24.5" rx="14.5" ry="6.2" transform="rotate(60 24 24.5)" stroke="url(#hstk-galpy-gala-orb)" stroke-opacity="0.82" stroke-width="1.35"/>
     <ellipse cx="24" cy="24.5" rx="14.5" ry="6.2" transform="rotate(120 24 24.5)" stroke="url(#hstk-galpy-gala-orb)" stroke-opacity="0.82" stroke-width="1.35"/>
     <circle cx="24" cy="24.5" r="3.2" fill="#fef08a" stroke="#ffffff" stroke-width="0.75"/>
     <circle cx="37.2" cy="24.5" r="1.9" fill="#67e8f9"/>`,
  ),

  // 23. COLOSSUS — Cosmology, Halo Concentration & Splashback Caustic
  colossus: buildGlassIcon(
    'colossus',
    {
      bg0: '#143354',
      bg1: '#0b1e36',
      bg2: '#060f1d',
      glow: '#38bdf8',
      rim0: '#7dd3fc',
      rim1: '#fbbf24',
      bounce: '#38bdf8',
    },
    `<linearGradient id="hstk-colossus-prof" x1="10" y1="13" x2="38" y2="36" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#fef08a"/>
      <stop offset="55%" stop-color="#38bdf8"/>
      <stop offset="100%" stop-color="#a78bfa"/>
    </linearGradient>`,
    `<circle cx="24" cy="24.5" r="13" stroke="#38bdf8" stroke-opacity="0.45" stroke-width="1.2" stroke-dasharray="3 2"/>
     <circle cx="24" cy="24.5" r="7.5" stroke="#fde047" stroke-opacity="0.75" stroke-width="1.3"/>
     <path d="M10 15.5C15.5 16.5 19.5 21 22.8 25.5C25.2 28.8 26.8 34.8 29 34.8C31.2 34.8 32.8 27.5 38.5 28.5" stroke="url(#hstk-colossus-prof)" stroke-width="2.2" stroke-linecap="round"/>
     <circle cx="29" cy="34.8" r="2" fill="#fb7185"/>`,
  ),

  // 24. halotools / halomod — Halo Occupation Distribution (Central + Satellites)
  halotools: buildGlassIcon(
    'halotools',
    {
      bg0: '#18374d',
      bg1: '#0d2031',
      bg2: '#06101b',
      glow: '#34d399',
      rim0: '#a7f3d0',
      rim1: '#38bdf8',
      bounce: '#2dd4bf',
    },
    `<radialGradient id="hstk-halotools-dm" cx="0.5" cy="0.5" r="0.5">
      <stop offset="0%" stop-color="#34d399" stop-opacity="0.55"/>
      <stop offset="68%" stop-color="#0ea5e9" stop-opacity="0.18"/>
      <stop offset="100%" stop-color="#0284c7" stop-opacity="0"/>
    </radialGradient>`,
    `<circle cx="24" cy="24.5" r="13.8" fill="url(#hstk-halotools-dm)" stroke="#6ee7b7" stroke-opacity="0.65" stroke-width="1.3"/>
     <circle cx="24" cy="24.5" r="4.1" fill="#fef08a" stroke="#ffffff" stroke-width="0.9"/>
     <circle cx="15.2" cy="18.2" r="2.2" fill="#67e8f9"/>
     <circle cx="32.8" cy="19.5" r="2" fill="#34d399"/>
     <circle cx="29.8" cy="32.2" r="2.2" fill="#a78bfa"/>
     <circle cx="16.5" cy="31.2" r="1.8" fill="#f9a8d4"/>
     <circle cx="24.5" cy="13.2" r="1.6" fill="#bae6fd"/>`,
  ),

  // 25. REBOUND — Symplectic N-Body Keplerian Orbits & MEGNO
  rebound: buildGlassIcon(
    'rebound',
    {
      bg0: '#162d57',
      bg1: '#0c1a38',
      bg2: '#060c1f',
      glow: '#fbbf24',
      rim0: '#fde68a',
      rim1: '#38bdf8',
      bounce: '#f59e0b',
    },
    `<radialGradient id="hstk-rebound-star" cx="0.5" cy="0.5" r="0.5">
      <stop offset="0%" stop-color="#ffffff"/>
      <stop offset="55%" stop-color="#fde047"/>
      <stop offset="100%" stop-color="#f97316" stop-opacity="0"/>
    </radialGradient>`,
    `<ellipse cx="24" cy="24.5" rx="15" ry="9.2" transform="rotate(-18 24 24.5)" stroke="#7dd3fc" stroke-opacity="0.68" stroke-width="1.35"/>
     <ellipse cx="24" cy="24.5" rx="9.2" ry="5.5" transform="rotate(24 24 24.5)" stroke="#fde68a" stroke-opacity="0.82" stroke-width="1.3"/>
     <circle cx="24" cy="24.5" r="4.8" fill="url(#hstk-rebound-star)"/>
     <circle cx="36.2" cy="20.4" r="2.5" fill="#38bdf8" stroke="#ffffff" stroke-width="0.75"/>
     <circle cx="15.8" cy="21" r="2.1" fill="#fb923c" stroke="#ffffff" stroke-width="0.7"/>
     <circle cx="27.8" cy="33.2" r="1.8" fill="#a78bfa"/>`,
  ),

  // 26. Athena++ / PLUTO — MHD Shock Front & Magnetic Flux Loops
  athena: buildGlassIcon(
    'athena',
    {
      bg0: '#123656',
      bg1: '#0b2038',
      bg2: '#050f1e',
      glow: '#22d3ee',
      rim0: '#67e8f9',
      rim1: '#f97316',
      bounce: '#38bdf8',
    },
    `<linearGradient id="hstk-athena-shock" x1="10" y1="12" x2="38" y2="36" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#67e8f9"/>
      <stop offset="52%" stop-color="#fde047"/>
      <stop offset="100%" stop-color="#f97316"/>
    </linearGradient>`,
    `<path d="M11 35C15 24 19.5 14 24 14C28.5 14 33 24 37 35" stroke="url(#hstk-athena-shock)" stroke-width="2.3" stroke-linecap="round"/>
     <path d="M15.5 35.5C18.5 27.5 21.2 21 24 21C26.8 21 29.5 27.5 32.5 35.5" stroke="#67e8f9" stroke-opacity="0.75" stroke-width="1.45" stroke-linecap="round"/>
     <path d="M10 22.5C15.5 19.5 32.5 19.5 38 22.5" stroke="#a5f3fc" stroke-opacity="0.7" stroke-width="1.2" stroke-dasharray="2.6 1.8"/>
     <path d="M9.5 29C16 26.2 32 26.2 38.5 29" stroke="#fdba74" stroke-opacity="0.7" stroke-width="1.2" stroke-dasharray="2.6 1.8"/>
     <circle cx="24" cy="14" r="2.4" fill="#fef08a"/>`,
  ),

  // 27. PHOEBE — Eclipsing Binary Stars & Primary/Secondary Light Curve
  phoebe: buildGlassIcon(
    'phoebe',
    {
      bg0: '#352252',
      bg1: '#1d1334',
      bg2: '#0d081a',
      glow: '#fbbf24',
      rim0: '#bae6fd',
      rim1: '#fb923c',
      bounce: '#f59e0b',
    },
    `<radialGradient id="hstk-phoebe-pri" cx="0.4" cy="0.4" r="0.6">
      <stop offset="0%" stop-color="#ffffff"/>
      <stop offset="55%" stop-color="#60a5fa"/>
      <stop offset="100%" stop-color="#1d4ed8"/>
    </radialGradient>
    <radialGradient id="hstk-phoebe-sec" cx="0.4" cy="0.4" r="0.6">
      <stop offset="0%" stop-color="#fef08a"/>
      <stop offset="60%" stop-color="#f97316"/>
      <stop offset="100%" stop-color="#b91c1c"/>
    </radialGradient>`,
    `<circle cx="19.5" cy="19.5" r="6.8" fill="url(#hstk-phoebe-pri)" stroke="#bae6fd" stroke-width="0.9"/>
     <circle cx="29" cy="21" r="5" fill="url(#hstk-phoebe-sec)" stroke="#fed7aa" stroke-width="0.9"/>
     <path d="M9 32.2H15.5L18.5 38L21.5 32.2H27.8L30 35.6L32.2 32.2H39" stroke="#fde68a" stroke-width="1.95" stroke-linecap="round" stroke-linejoin="round"/>`,
  ),

  // 28. GIZMO / FIRE-2 — Bipolar Starburst Outflows & Galactic Wind
  'gizmo-fire': buildGlassIcon(
    'gizmo-fire',
    {
      bg0: '#421e35',
      bg1: '#261022',
      bg2: '#120712',
      glow: '#f97316',
      rim0: '#fde047',
      rim1: '#f43f5e',
      bounce: '#fb923c',
    },
    `<linearGradient id="hstk-gizmo-fire-plume" x1="24" y1="9" x2="24" y2="39" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#f43f5e" stop-opacity="0.22"/>
      <stop offset="35%" stop-color="#fb923c" stop-opacity="0.72"/>
      <stop offset="50%" stop-color="#fef08a" stop-opacity="0.95"/>
      <stop offset="65%" stop-color="#fb923c" stop-opacity="0.72"/>
      <stop offset="100%" stop-color="#f43f5e" stop-opacity="0.22"/>
    </linearGradient>`,
    `<path d="M16.5 11.5C19.5 17 21.8 21.5 24 24.5C26.2 21.5 28.5 17 31.5 11.5" fill="url(#hstk-gizmo-fire-plume)" stroke="#fdba74" stroke-width="1.35" stroke-linecap="round"/>
     <path d="M16.5 37.5C19.5 32 21.8 27.5 24 24.5C26.2 27.5 28.5 32 31.5 37.5" fill="url(#hstk-gizmo-fire-plume)" stroke="#fb7185" stroke-width="1.35" stroke-linecap="round"/>
     <ellipse cx="24" cy="24.5" rx="14" ry="3.2" fill="#e0f2fe" fill-opacity="0.25" stroke="#7dd3fc" stroke-width="1.45"/>
     <circle cx="24" cy="24.5" r="2.8" fill="#ffffff"/>`,
  ),

  // 29. MESA — Stellar Interior Onion Shells & HR Evolutionary Track
  mesa: buildGlassIcon(
    'mesa',
    {
      bg0: '#42231e',
      bg1: '#261414',
      bg2: '#13090a',
      glow: '#f59e0b',
      rim0: '#fde68a',
      rim1: '#ef4444',
      bounce: '#fb923c',
    },
    `<radialGradient id="hstk-mesa-core" cx="0.5" cy="0.5" r="0.5">
      <stop offset="0%" stop-color="#ffffff"/>
      <stop offset="35%" stop-color="#fde047"/>
      <stop offset="72%" stop-color="#f97316"/>
      <stop offset="100%" stop-color="#dc2626" stop-opacity="0.2"/>
    </radialGradient>`,
    `<circle cx="21" cy="24.5" r="11.5" fill="url(#hstk-mesa-core)" stroke="#fdba74" stroke-opacity="0.72" stroke-width="1.2"/>
     <circle cx="21" cy="24.5" r="7.4" stroke="#fef08a" stroke-opacity="0.82" stroke-width="1.15"/>
     <circle cx="21" cy="24.5" r="3.6" fill="#ffffff"/>
     <path d="M26 35.5C31.5 32 35.5 26 36.2 19.5C36.6 15.8 34.2 13 31 12.2" stroke="#67e8f9" stroke-width="1.8" stroke-linecap="round"/>
     <circle cx="31" cy="12.2" r="2" fill="#67e8f9"/>`,
  ),

  // 30. SWIFT / swiftsimio — SPH Smoothed-Particle Hydrodynamics Swirl
  swift: buildGlassIcon(
    'swift',
    {
      bg0: '#123854',
      bg1: '#0a2036',
      bg2: '#050f1d',
      glow: '#38bdf8',
      rim0: '#7dd3fc',
      rim1: '#2dd4bf',
      bounce: '#22d3ee',
    },
    `<radialGradient id="hstk-swift-sph" cx="0.5" cy="0.5" r="0.5">
      <stop offset="0%" stop-color="#ffffff"/>
      <stop offset="50%" stop-color="#38bdf8" stop-opacity="0.75"/>
      <stop offset="100%" stop-color="#0ea5e9" stop-opacity="0"/>
    </radialGradient>`,
    `<path d="M12.5 29.5C13 19.5 20.5 14 29 15.5C34.8 16.5 37.5 21.8 36 27.5C34.4 33.4 27.5 36.2 21.5 34" stroke="#7dd3fc" stroke-opacity="0.62" stroke-width="1.35" stroke-linecap="round"/>
     <circle cx="24" cy="24.5" r="6" fill="url(#hstk-swift-sph)"/>
     <circle cx="15" cy="21" r="3.4" fill="#38bdf8" fill-opacity="0.45" stroke="#bae6fd" stroke-width="0.9"/>
     <circle cx="31.5" cy="17.5" r="3" fill="#2dd4bf" fill-opacity="0.5" stroke="#99f6e4" stroke-width="0.9"/>
     <circle cx="34.2" cy="29" r="3.2" fill="#818cf8" fill-opacity="0.48" stroke="#c7d2fe" stroke-width="0.9"/>
     <circle cx="18.2" cy="33.5" r="2.7" fill="#67e8f9" fill-opacity="0.52" stroke="#e0f2fe" stroke-width="0.85"/>
     <circle cx="24" cy="24.5" r="2.3" fill="#ffffff"/>`,
  ),
  // 38. rbcodes — Interactive Continuum Fitting, EW/AODM Trough & v_90 Velocity Window
  rbcodes: buildGlassIcon(
    'rbcodes',
    {
      bg0: '#10324a',
      bg1: '#0a1c30',
      bg2: '#050c19',
      glow: '#22d3ee',
      rim0: '#67e8f9',
      rim1: '#38bdf8',
      bounce: '#34d399',
    },
    `<linearGradient id="hstk-rbcodes-ew" x1="24" y1="18" x2="24" y2="36" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#38bdf8" stop-opacity="0.62"/>
      <stop offset="100%" stop-color="#34d399" stop-opacity="0.12"/>
    </linearGradient>
    <linearGradient id="hstk-rbcodes-cont" x1="8" y1="18" x2="40" y2="18" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#67e8f9"/>
      <stop offset="50%" stop-color="#ffffff"/>
      <stop offset="100%" stop-color="#34d399"/>
    </linearGradient>`,
    `<rect x="15.5" y="13.5" width="17" height="23.5" rx="2.2" fill="#38bdf8" fill-opacity="0.14"/>
     <line x1="15.5" y1="13.5" x2="15.5" y2="37" stroke="#67e8f9" stroke-opacity="0.7" stroke-width="1" stroke-dasharray="2 2"/>
     <line x1="32.5" y1="13.5" x2="32.5" y2="37" stroke="#67e8f9" stroke-opacity="0.7" stroke-width="1" stroke-dasharray="2 2"/>
     <path d="M15.5 18.2L19 18.8C20.6 19.6 21.8 31.5 23.4 33.4C24.8 35 26 26.8 27.6 29.2C29 31.2 30.6 20 32.5 18.2Z" fill="url(#hstk-rbcodes-ew)"/>
     <path d="M8.5 19.2C14.5 17.8 21 17.6 27 17.9C32 18.2 36.2 18.8 39.5 19.4" stroke="url(#hstk-rbcodes-cont)" stroke-width="1.35" stroke-linecap="round"/>
     <path d="M8.5 19.4L13.5 18.5L16.5 18.4C19.5 18.4 21.2 31.8 23.3 33.5C24.9 34.8 26.2 26.4 27.8 29.2C29.4 31.8 30.8 18.8 33.5 18.5L39.5 19.5" stroke="#ffffff" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"/>
     <line x1="24.2" y1="15.2" x2="24.2" y2="35.8" stroke="#fbbf24" stroke-width="1.1" stroke-opacity="0.88"/>
     <circle cx="11.5" cy="18.7" r="1.4" fill="#67e8f9"/>
     <circle cx="36.5" cy="18.9" r="1.4" fill="#34d399"/>`,
  ),
  // 35. msaexp — JWST NIRSpec MSA Micro-Shutter Array & Dispersed IR Spectrum
  msaexp: buildGlassIcon(
    'msaexp',
    {
      bg0: '#1f2354',
      bg1: '#0f1636',
      bg2: '#070a1c',
      glow: '#f59e0b',
      rim0: '#fcd34d',
      rim1: '#38bdf8',
      bounce: '#f472b6',
    },
    `<linearGradient id="hstk-msaexp-gold" x1="10" y1="8" x2="26" y2="24" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#fef08a"/><stop offset="50%" stop-color="#f59e0b"/><stop offset="100%" stop-color="#b45309"/></linearGradient><linearGradient id="hstk-msaexp-specbar" x1="9" y1="33" x2="39" y2="33" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#38bdf8"/><stop offset="38%" stop-color="#34d399"/><stop offset="72%" stop-color="#fbbf24"/><stop offset="100%" stop-color="#fb7185"/></linearGradient>`,
    `<polygon points="16.5,9.5 21.5,12.4 21.5,18.2 16.5,21.1 11.5,18.2 11.5,12.4" fill="url(#hstk-msaexp-gold)" fill-opacity="0.28" stroke="url(#hstk-msaexp-gold)" stroke-width="1.35"/><polygon points="16.5,12.2 19.2,13.7 19.2,16.9 16.5,18.4 13.8,16.9 13.8,13.7" fill="url(#hstk-msaexp-gold)" fill-opacity="0.65"/><g stroke="#93c5fd" stroke-opacity="0.72" stroke-width="0.9"><rect x="25.5" y="10.5" width="3.5" height="2.4" rx="0.6" fill="#38bdf8" fill-opacity="0.25"/><rect x="30.2" y="10.5" width="3.5" height="2.4" rx="0.6" fill="#38bdf8" fill-opacity="0.85"/><rect x="34.9" y="10.5" width="3.5" height="2.4" rx="0.6" fill="#38bdf8" fill-opacity="0.22"/><rect x="25.5" y="14.2" width="3.5" height="2.4" rx="0.6" fill="#38bdf8" fill-opacity="0.22"/><rect x="30.2" y="14.2" width="3.5" height="2.4" rx="0.6" fill="#fbbf24" fill-opacity="0.9"/><rect x="34.9" y="14.2" width="3.5" height="2.4" rx="0.6" fill="#38bdf8" fill-opacity="0.22"/><rect x="25.5" y="17.9" width="3.5" height="2.4" rx="0.6" fill="#38bdf8" fill-opacity="0.22"/><rect x="30.2" y="17.9" width="3.5" height="2.4" rx="0.6" fill="#38bdf8" fill-opacity="0.25"/><rect x="34.9" y="17.9" width="3.5" height="2.4" rx="0.6" fill="#fb7185" fill-opacity="0.75"/></g><rect x="9.5" y="25.5" width="29" height="4.2" rx="2.1" fill="url(#hstk-msaexp-specbar)" fill-opacity="0.34"/><path d="M9.5 36.5H16.2L18.4 31.2L20.4 36.5H25.2L27.6 26.8L29.8 36.5H33.4L35.1 32.8L36.8 36.5H38.8" stroke="url(#hstk-msaexp-specbar)" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>`,
  ),
  // 31. pyigm — Quasar Sightline Piercing CGM Halo & H I CDDF Broken Power-Law
  pyigm: buildGlassIcon(
    'pyigm',
    {
      bg0: '#162958',
      bg1: '#0c1836',
      bg2: '#060c1f',
      glow: '#38bdf8',
      rim0: '#7dd3fc',
      rim1: '#a78bfa',
      bounce: '#34d399',
    },
    `<radialGradient id="hstk-pyigm-halo" cx="0.5" cy="0.5" r="0.5">
      <stop offset="0%" stop-color="#38bdf8" stop-opacity="0.58"/>
      <stop offset="58%" stop-color="#818cf8" stop-opacity="0.22"/>
      <stop offset="100%" stop-color="#38bdf8" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="hstk-pyigm-ray" x1="8" y1="24" x2="40" y2="24" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#fef08a"/>
      <stop offset="45%" stop-color="#7dd3fc"/>
      <stop offset="100%" stop-color="#34d399"/>
    </linearGradient>`,
    `<circle cx="24.5" cy="23.5" r="11.5" fill="url(#hstk-pyigm-halo)"/>
     <circle cx="24.5" cy="23.5" r="9.2" stroke="#7dd3fc" stroke-opacity="0.52" stroke-width="1.05" stroke-dasharray="2.4 2.2"/>
     <circle cx="24.5" cy="23.5" r="4.6" fill="#0ea5e9" fill-opacity="0.28" stroke="#bae6fd" stroke-width="0.95"/>
     <path d="M8.5 18.5L39.5 18.5" stroke="url(#hstk-pyigm-ray)" stroke-width="1.35" stroke-linecap="round"/>
     <circle cx="9.8" cy="18.5" r="2.1" fill="#fef08a"/>
     <path d="M10.5 36.2L17.5 32.5L23.5 30.8L29.5 29.8L34.2 31.8L38.2 37.2" stroke="#6ee7b7" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"/>
     <circle cx="23.5" cy="18.5" r="1.4" fill="#ffffff"/>
     <circle cx="29.5" cy="18.5" r="1.25" fill="#c4b5fd"/>`,
  ),
  // 31. PIANISTpy — Anisotropic Halo & N-Body Velocity Ellipsoid
  pianistpy: buildGlassIcon(
    'pianistpy',
    {
      bg0: '#1b1d4e',
      bg1: '#0f1333',
      bg2: '#07091b',
      glow: '#818cf8',
      rim0: '#a5b4fc',
      rim1: '#38bdf8',
      bounce: '#f59e0b',
    },
    `<radialGradient id="hstk-pianistpy-core" cx="0.5" cy="0.5" r="0.5">
       <stop offset="0%" stop-color="#ffffff"/>
       <stop offset="35%" stop-color="#a5b4fc"/>
       <stop offset="72%" stop-color="#6366f1" stop-opacity="0.55"/>
       <stop offset="100%" stop-color="#6366f1" stop-opacity="0"/>
     </radialGradient>
     <linearGradient id="hstk-pianistpy-orb" x1="10" y1="10" x2="38" y2="38" gradientUnits="userSpaceOnUse">
       <stop offset="0%" stop-color="#38bdf8"/>
       <stop offset="50%" stop-color="#c084fc"/>
       <stop offset="100%" stop-color="#fbbf24"/>
     </linearGradient>`,
    `<circle cx="24" cy="24.5" r="14.5" stroke="#94a3b8" stroke-opacity="0.48" stroke-width="1.15" stroke-dasharray="2.4 2.2"/>
     <ellipse cx="24" cy="24.5" rx="13.5" ry="4.8" transform="rotate(-28 24 24.5)" stroke="url(#hstk-pianistpy-orb)" stroke-opacity="0.92" stroke-width="1.45"/>
     <ellipse cx="24" cy="24.5" rx="13.5" ry="4.8" transform="rotate(32 24 24.5)" stroke="url(#hstk-pianistpy-orb)" stroke-opacity="0.78" stroke-width="1.3"/>
     <ellipse cx="24" cy="24.5" rx="12.2" ry="4.2" transform="rotate(90 24 24.5)" stroke="#38bdf8" stroke-opacity="0.6" stroke-width="1.15"/>
     <circle cx="24" cy="24.5" r="7.2" fill="url(#hstk-pianistpy-core)"/>
     <circle cx="14.2" cy="18.2" r="1.5" fill="#38bdf8"/>
     <circle cx="33.8" cy="30.6" r="1.5" fill="#fbbf24"/>
     <circle cx="32.4" cy="17.0" r="1.35" fill="#c084fc"/>
     <circle cx="15.8" cy="31.8" r="1.35" fill="#7dd3fc"/>
     <circle cx="24" cy="24.5" r="2.2" fill="#ffffff"/>`,
  ),
  linetools: buildGlassIcon(
    'linetools',
    {
      bg0: '#0a2240',
      bg1: '#07162e',
      bg2: '#040b18',
      glow: '#38bdf8',
      rim0: '#7dd3fc',
      rim1: '#818cf8',
      bounce: '#34d399',
    },
    `<linearGradient id="hstk-linetools-spec1" x1="8" y1="18" x2="40" y2="18" gradientUnits="userSpaceOnUse">
       <stop offset="0%" stop-color="#38bdf8"/>
       <stop offset="50%" stop-color="#7dd3fc"/>
       <stop offset="100%" stop-color="#34d399"/>
     </linearGradient>
     <linearGradient id="hstk-linetools-spec2" x1="8" y1="30" x2="40" y2="30" gradientUnits="userSpaceOnUse">
       <stop offset="0%" stop-color="#a78bfa"/>
       <stop offset="50%" stop-color="#f472b6"/>
       <stop offset="100%" stop-color="#fbbf24"/>
     </linearGradient>
     <linearGradient id="hstk-linetools-win" x1="24" y1="11" x2="24" y2="38" gradientUnits="userSpaceOnUse">
       <stop offset="0%" stop-color="#38bdf8" stop-opacity="0.28"/>
       <stop offset="100%" stop-color="#34d399" stop-opacity="0.08"/>
     </linearGradient>`,
    `<rect x="17.5" y="11" width="13" height="27" rx="2" fill="url(#hstk-linetools-win)" stroke="#7dd3fc" stroke-opacity="0.45" stroke-width="0.75"/>
     <line x1="24" y1="10.5" x2="24" y2="38.5" stroke="#e0f2fe" stroke-opacity="0.55" stroke-width="0.8" stroke-dasharray="2 2"/>
     <path d="M9 16.5 H16.5 L19.2 22.8 L22.2 17.5 L25.6 24.4 L29 17.2 H39" stroke="url(#hstk-linetools-spec1)" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" fill="none"/>
     <path d="M9 29 H17 L20 34.5 L23.5 30 L26.5 35.8 L29.8 29.4 H39" stroke="url(#hstk-linetools-spec2)" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" fill="none"/>
     <circle cx="25.6" cy="24.4" r="1.5" fill="#ffffff"/>
     <circle cx="26.5" cy="35.8" r="1.5" fill="#fde68a"/>`,
  ),
  // 33. VoigtFit — Multi-Component QSO/DLA Absorption Profile & Lorentzian Damping Wings
  voigtfit: buildGlassIcon(
    'voigtfit',
    {
      bg0: '#0d2d4a',
      bg1: '#091b33',
      bg2: '#050d1c',
      glow: '#22d3ee',
      rim0: '#67e8f9',
      rim1: '#818cf8',
      bounce: '#38bdf8',
    },
    `<linearGradient id="hstk-voigtfit-wing" x1="7" y1="15" x2="41" y2="37" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#67e8f9"/>
      <stop offset="50%" stop-color="#38bdf8"/>
      <stop offset="100%" stop-color="#a78bfa"/>
    </linearGradient>
    <linearGradient id="hstk-voigtfit-fill" x1="24" y1="14" x2="24" y2="38" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#22d3ee" stop-opacity="0.34"/>
      <stop offset="100%" stop-color="#6366f1" stop-opacity="0.04"/>
    </linearGradient>`,
    `<line x1="7" y1="15" x2="41" y2="15" stroke="#94a3b8" stroke-opacity="0.35" stroke-width="0.9" stroke-dasharray="2 2"/>
    <path d="M7 15.2C11.5 15.6 15 17.8 18.2 26.5C19.8 31.2 21.5 34.8 24 34.8C26.5 34.8 28.2 31.2 29.8 26.5C33 17.8 36.5 15.6 41 15.2V15H7Z" fill="url(#hstk-voigtfit-fill)"/>
    <path d="M7 15.2C11.5 15.6 15 17.8 18.2 26.5C19.8 31.2 21.5 34.8 24 34.8C26.5 34.8 28.2 31.2 29.8 26.5C33 17.8 36.5 15.6 41 15.2" stroke="url(#hstk-voigtfit-wing)" stroke-width="2.1" stroke-linecap="round"/>
    <path d="M13 15.4C15.2 16 16.6 24.5 18.4 24.5C20.2 24.5 21.4 16.4 23.6 15.4" stroke="#f59e0b" stroke-width="1.2" stroke-dasharray="2 1.6" stroke-linecap="round"/>
    <path d="M24.2 15.4C26.4 16.4 27.6 26.2 29.6 26.2C31.6 26.2 32.8 16 35 15.4" stroke="#c084fc" stroke-width="1.2" stroke-dasharray="2 1.6" stroke-linecap="round"/>
    <line x1="18.4" y1="9.5" x2="18.4" y2="13.2" stroke="#fbbf24" stroke-width="1.35" stroke-linecap="round"/>
    <line x1="24" y1="8.8" x2="24" y2="13.2" stroke="#67e8f9" stroke-width="1.35" stroke-linecap="round"/>
    <line x1="29.6" y1="9.5" x2="29.6" y2="13.2" stroke="#c084fc" stroke-width="1.35" stroke-linecap="round"/>
    <path d="M9 39.2L14 38.4L19 40.1L24 38.7L29 39.8L34 38.5L39 39.4" stroke="#34d399" stroke-width="1.15" stroke-linecap="round" stroke-linejoin="round"/>`,
  ),
  /** RASCAS / COLT: Resonant-scattering CGM Ly-alpha halo + photon walk + double-peaked emergent profile */
  rascas: buildGlassIcon(
    'rascas',
    {
      bg0: '#10224a',
      bg1: '#0a1432',
      bg2: '#160c30',
      glow: '#38bdf8',
      rim0: '#67e8f9',
      rim1: '#818cf8',
      bounce: '#c084fc',
    },
    `<radialGradient id="hstk-rascas-halo" cx="0.5" cy="0.42" r="0.38">
      <stop offset="0%" stop-color="#e0f2fe" stop-opacity="0.95"/>
      <stop offset="35%" stop-color="#38bdf8" stop-opacity="0.55"/>
      <stop offset="72%" stop-color="#818cf8" stop-opacity="0.22"/>
      <stop offset="100%" stop-color="#818cf8" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="hstk-rascas-lyaspec" x1="9" y1="39" x2="39" y2="39" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#38bdf8"/>
      <stop offset="50%" stop-color="#a78bfa"/>
      <stop offset="100%" stop-color="#fb7185"/>
    </linearGradient>`,
    `<circle cx="24" cy="20" r="13.5" fill="url(#hstk-rascas-halo)"/>
    <circle cx="24" cy="20" r="10.2" stroke="#67e8f9" stroke-opacity="0.32" stroke-width="0.9" stroke-dasharray="2.4 2.2"/>
    <circle cx="24" cy="20" r="6.2" stroke="#c084fc" stroke-opacity="0.48" stroke-width="0.9"/>
    <circle cx="24" cy="20" r="2.4" fill="#f8fafc"/>
    <path d="M24 20L20.5 16.5L26 14.5L29.5 18.8L34.5 14" stroke="#fde047" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"/>
    <circle cx="34.5" cy="14" r="1.4" fill="#fde047"/>
    <path d="M9 39.5C13 39.5 15.2 38.8 17.5 34.4C19 31.6 20.6 33.4 22.4 37.6C24 38.6 25.4 37.8 27 32.2C28.8 26.8 31 28.5 33.2 35.8C34.8 38.8 36.8 39.5 39 39.5" stroke="url(#hstk-rascas-lyaspec)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>`,
  ),
  // 32. SMART — JWST Radiative-Transfer SED Decomposition & Bayesian MCMC Torus Prism
  smart: buildGlassIcon(
    'smart',
    {
      bg0: '#2e1038',
      bg1: '#1a0b2e',
      bg2: '#090717',
      glow: '#f59e0b',
      rim0: '#fcd34d',
      rim1: '#e879f9',
      bounce: '#38bdf8',
    },
    `<linearGradient id="hstk-smart-sed" x1="8" y1="30" x2="40" y2="16" gradientUnits="userSpaceOnUse">
       <stop offset="0%" stop-color="#38bdf8"/>
       <stop offset="50%" stop-color="#fbbf24"/>
       <stop offset="100%" stop-color="#f97316"/>
     </linearGradient>
     <linearGradient id="hstk-smart-torus" x1="14" y1="22" x2="36" y2="34" gradientUnits="userSpaceOnUse">
       <stop offset="0%" stop-color="#e879f9" stop-opacity="0.88"/>
       <stop offset="100%" stop-color="#f59e0b" stop-opacity="0.28"/>
     </linearGradient>
     <linearGradient id="hstk-smart-post" x1="24" y1="10" x2="24" y2="39" gradientUnits="userSpaceOnUse">
       <stop offset="0%" stop-color="#fbbf24" stop-opacity="0.30"/>
       <stop offset="100%" stop-color="#a855f7" stop-opacity="0.04"/>
     </linearGradient>`,
    `<ellipse cx="24" cy="24" rx="13.5" ry="6.2" transform="rotate(-14 24 24)" fill="url(#hstk-smart-torus)" stroke="#f5d0fe" stroke-opacity="0.55" stroke-width="0.9"/>
     <path d="M8.5 34.5 C12.5 32 14.5 22 18.5 20.5 C22 19.2 23.5 25.5 26.8 17.5 C30 10.5 34 15.5 39.5 27.5 L39.5 37 L8.5 37 Z" fill="url(#hstk-smart-post)"/>
     <path d="M8.5 34.5 C12.5 32 14.5 22 18.5 20.5 C22 19.2 23.5 25.5 26.8 17.5 C30 10.5 34 15.5 39.5 27.5" stroke="url(#hstk-smart-sed)" stroke-width="2.15" stroke-linecap="round" fill="none"/>
     <path d="M10 35.5 C15 33 21 26 27 24.5 C32 23.5 35.5 28 39 33" stroke="#34d399" stroke-opacity="0.75" stroke-width="1.2" stroke-dasharray="2.2 1.8" fill="none"/>
     <circle cx="15.2" cy="24.5" r="1.6" fill="#38bdf8" stroke="#ffffff" stroke-width="0.6"/>
     <circle cx="24.2" cy="21.8" r="1.7" fill="#fbbf24" stroke="#ffffff" stroke-width="0.6"/>
     <circle cx="31.5" cy="14.6" r="1.7" fill="#f97316" stroke="#ffffff" stroke-width="0.6"/>`,
  ),
  // 37. GalaPy — Panchromatic UV-to-Radio SED & Two-Component Energy-Balanced Dust Re-Emission
  galapy: buildGlassIcon(
    'galapy',
    {
      bg0: '#1a1638',
      bg1: '#0f1229',
      bg2: '#070917',
      glow: '#f59e0b',
      rim0: '#38bdf8',
      rim1: '#fb923c',
      bounce: '#c084fc',
    },
    `<linearGradient id="hstk-galapy-sed" x1="7" y1="24" x2="41" y2="24" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#38bdf8"/>
      <stop offset="32%" stop-color="#22d3ee"/>
      <stop offset="62%" stop-color="#fbbf24"/>
      <stop offset="82%" stop-color="#fb923c"/>
      <stop offset="100%" stop-color="#c084fc"/>
    </linearGradient>
    <linearGradient id="hstk-galapy-dust" x1="20" y1="14" x2="36" y2="36" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#fbbf24" stop-opacity="0.34"/>
      <stop offset="100%" stop-color="#f97316" stop-opacity="0.04"/>
    </linearGradient>
    <linearGradient id="hstk-galapy-uv" x1="9" y1="16" x2="22" y2="36" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#38bdf8" stop-opacity="0.28"/>
      <stop offset="100%" stop-color="#38bdf8" stop-opacity="0.02"/>
    </linearGradient>`,
    `<path d="M8.5 34.5C11 23 14.5 16.5 17.8 18.2C20.2 19.4 21.8 27.2 24 27.8V35.5H8.5Z" fill="url(#hstk-galapy-uv)"/>
    <path d="M22.5 35.5V27.6C25.4 26.8 27.5 15.2 31.2 15.2C34.5 15.2 36.6 25.5 39.5 32.5V35.5Z" fill="url(#hstk-galapy-dust)"/>
    <path d="M8.5 34.5C10.8 22.8 14.2 15.6 17.6 17.5C20.2 19 21.8 27.4 24 27.6C26.2 27.8 27.8 14.6 31.2 14.8C34.4 15 36.2 26.8 39.5 30.8" stroke="url(#hstk-galapy-sed)" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" fill="none"/>
    <path d="M10.5 28.5C12.8 17.5 15.8 12.8 18.5 14.8" stroke="#7dd3fc" stroke-opacity="0.72" stroke-width="1.2" stroke-dasharray="2 1.8" stroke-linecap="round" fill="none"/>
    <circle cx="17.6" cy="17.5" r="1.65" fill="#7dd3fc"/>
    <circle cx="31.2" cy="14.8" r="1.85" fill="#fde68a"/>
    <circle cx="38.2" cy="29.4" r="1.45" fill="#d8b4fe"/>`,
  ),

  // 39. galax — JAX-Differentiable Galactic Dynamics, Symplectic Orbits & Tidal Streams
  galax: buildGlassIcon(
    'galax',
    {
      bg0: '#172554',
      bg1: '#0c1636',
      bg2: '#050816',
      glow: '#38bdf8',
      rim0: '#7dd3fc',
      rim1: '#a78bfa',
      bounce: '#fbbf24',
    },
    `<linearGradient id="hstk-galax-orb" x1="8" y1="10" x2="40" y2="38" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#38bdf8"/>
      <stop offset="52%" stop-color="#a78bfa"/>
      <stop offset="100%" stop-color="#fbbf24"/>
    </linearGradient>
    <radialGradient id="hstk-galax-core" cx="0.5" cy="0.5" r="0.5">
      <stop offset="0%" stop-color="#ffffff"/>
      <stop offset="55%" stop-color="#7dd3fc"/>
      <stop offset="100%" stop-color="#38bdf8" stop-opacity="0"/>
    </radialGradient>`,
    `<ellipse cx="24" cy="24.5" rx="15" ry="6.2" transform="rotate(-24 24 24.5)" stroke="url(#hstk-galax-orb)" stroke-opacity="0.88" stroke-width="1.45"/>
     <ellipse cx="24" cy="24.5" rx="14" ry="5.6" transform="rotate(36 24 24.5)" stroke="url(#hstk-galax-orb)" stroke-opacity="0.72" stroke-width="1.25"/>
     <path d="M11 30.5C15.5 23.2 22.8 18.8 36.5 16.5" stroke="#fbbf24" stroke-width="1.4" stroke-linecap="round" stroke-dasharray="2.4 2.2"/>
     <circle cx="14.5" cy="26.2" r="1.45" fill="#fbbf24"/>
     <circle cx="33.8" cy="17.3" r="1.45" fill="#c4b5fd"/>
     <circle cx="24" cy="24.5" r="5.2" fill="url(#hstk-galax-core)"/>
     <circle cx="24" cy="24.5" r="2.1" fill="#ffffff"/>
     <path d="M29.5 29.5L36.5 34.5M36.5 34.5L32.8 34.8M36.5 34.5L35.6 30.9" stroke="#7dd3fc" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"/>`,
  ),

  // 38. halox — Differentiable JAX Halo Mass Function, Bias & Cosmological Sensitivities
  halox: buildGlassIcon(
    'halox',
    {
      bg0: '#16214e',
      bg1: '#0c1535',
      bg2: '#060a1e',
      glow: '#22d3ee',
      rim0: '#a78bfa',
      rim1: '#38bdf8',
      bounce: '#34d399',
    },
    `<linearGradient id="hstk-halox-hmf" x1="9" y1="14" x2="38" y2="36" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#c4b5fd"/>
      <stop offset="52%" stop-color="#38bdf8"/>
      <stop offset="100%" stop-color="#34d399"/>
    </linearGradient>
    <radialGradient id="hstk-halox-halo" cx="0.5" cy="0.5" r="0.5">
      <stop offset="0%" stop-color="#e0f2fe" stop-opacity="0.9"/>
      <stop offset="55%" stop-color="#38bdf8" stop-opacity="0.45"/>
      <stop offset="100%" stop-color="#6366f1" stop-opacity="0"/>
    </radialGradient>`,
    `<circle cx="17" cy="20" r="8.5" fill="url(#hstk-halox-halo)"/>
     <circle cx="17" cy="20" r="4.8" stroke="#a78bfa" stroke-opacity="0.72" stroke-width="1.05"/>
     <circle cx="17" cy="20" r="1.8" fill="#ffffff"/>
     <path d="M9.5 16.5C15.5 17 21.5 19.2 26.8 23.6C31.2 27.3 34.4 31.8 36.8 37.5" stroke="url(#hstk-halox-hmf)" stroke-width="2.2" stroke-linecap="round"/>
     <path d="M18.5 18.8L34.5 15.2" stroke="#34d399" stroke-width="1.5" stroke-linecap="round" stroke-dasharray="2.4 2"/>
     <path d="M31.6 13.4L35.4 15L32.8 18.2" stroke="#6ee7b7" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round"/>
     <circle cx="24.5" cy="21.8" r="2.2" fill="#34d399" stroke="#ecfdf5" stroke-width="0.9"/>`,
  ),

  // 36. THOR — Voronoi CGM Halo & Resonant-Line Monte Carlo Photon Scattering
  thor: buildGlassIcon(
    'thor',
    {
      bg0: '#10244a',
      bg1: '#0a1632',
      bg2: '#040a18',
      glow: '#38bdf8',
      rim0: '#7dd3fc',
      rim1: '#f59e0b',
      bounce: '#22d3ee',
    },
    `<linearGradient id="hstk-thor-ray" x1="10" y1="34" x2="39" y2="12" gradientUnits="userSpaceOnUse">
       <stop offset="0%" stop-color="#38bdf8"/>
       <stop offset="50%" stop-color="#fde047"/>
       <stop offset="100%" stop-color="#fb923c"/>
     </linearGradient>
     <radialGradient id="hstk-thor-halo" cx="24" cy="24" r="15" gradientUnits="userSpaceOnUse">
       <stop offset="0%" stop-color="#38bdf8" stop-opacity="0.34"/>
       <stop offset="65%" stop-color="#6366f1" stop-opacity="0.14"/>
       <stop offset="100%" stop-color="#0f172a" stop-opacity="0"/>
     </radialGradient>`,
    `<circle cx="24" cy="24" r="15" fill="url(#hstk-thor-halo)"/>
     <polygon points="24,10 34,16 32,29 21,36 12,28 14,16" fill="none" stroke="#7dd3fc" stroke-opacity="0.52" stroke-width="1.1"/>
     <line x1="24" y1="10" x2="22" y2="23" stroke="#93c5fd" stroke-opacity="0.38" stroke-width="0.85"/>
     <line x1="34" y1="16" x2="22" y2="23" stroke="#93c5fd" stroke-opacity="0.38" stroke-width="0.85"/>
     <line x1="32" y1="29" x2="22" y2="23" stroke="#93c5fd" stroke-opacity="0.38" stroke-width="0.85"/>
     <line x1="21" y1="36" x2="22" y2="23" stroke="#93c5fd" stroke-opacity="0.38" stroke-width="0.85"/>
     <line x1="12" y1="28" x2="22" y2="23" stroke="#93c5fd" stroke-opacity="0.38" stroke-width="0.85"/>
     <line x1="14" y1="16" x2="22" y2="23" stroke="#93c5fd" stroke-opacity="0.38" stroke-width="0.85"/>
     <path d="M11 32 L18.5 26.5 L22 23 L27.5 18.5 L31 24 L37.5 13.5" stroke="url(#hstk-thor-ray)" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" fill="none"/>
     <circle cx="22" cy="23" r="2.2" fill="#ffffff"/>
     <circle cx="27.5" cy="18.5" r="1.5" fill="#fde047"/>
     <circle cx="37.5" cy="13.5" r="1.7" fill="#fb923c"/>`,
  ),
  // 41. DSPS / Diffstar — Differentiable Stellar Population Synthesis & SFH(t) Autodiff
  dsps: buildGlassIcon(
    'dsps',
    {
      bg0: '#26144d',
      bg1: '#150c33',
      bg2: '#09061a',
      glow: '#ec4899',
      rim0: '#f9a8d4',
      rim1: '#38bdf8',
      bounce: '#fbbf24',
    },
    `<linearGradient id="hstk-dsps-sfh" x1="8" y1="34" x2="40" y2="14" gradientUnits="userSpaceOnUse">
       <stop offset="0%" stop-color="#38bdf8"/>
       <stop offset="52%" stop-color="#f472b6"/>
       <stop offset="100%" stop-color="#fbbf24"/>
     </linearGradient>
     <linearGradient id="hstk-dsps-fill" x1="24" y1="14" x2="24" y2="38" gradientUnits="userSpaceOnUse">
       <stop offset="0%" stop-color="#f472b6" stop-opacity="0.34"/>
       <stop offset="100%" stop-color="#38bdf8" stop-opacity="0.03"/>
     </linearGradient>
     <linearGradient id="hstk-dsps-grad" x1="18" y1="26" x2="36" y2="12" gradientUnits="userSpaceOnUse">
       <stop offset="0%" stop-color="#34d399"/>
       <stop offset="100%" stop-color="#a7f3d0"/>
     </linearGradient>`,
    `<path d="M8.5 35.5C12.5 29 15.8 16.5 21.5 16.5C26.5 16.5 29.5 22.8 33.8 29.2C35.8 32 37.8 33.8 39.5 34.8V37.5H8.5V35.5Z" fill="url(#hstk-dsps-fill)"/>
     <path d="M8.5 35.5C12.5 29 15.8 16.5 21.5 16.5C26.5 16.5 29.5 22.8 33.8 29.2C35.8 32 37.8 33.8 39.5 34.8" stroke="url(#hstk-dsps-sfh)" stroke-width="2.25" stroke-linecap="round"/>
     <path d="M21.5 16.5L35.2 12.6" stroke="url(#hstk-dsps-grad)" stroke-width="1.5" stroke-linecap="round" stroke-dasharray="2.2 1.8"/>
     <path d="M32.2 10.9L36 12.3L33.5 15.5" stroke="#6ee7b7" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>
     <polygon points="15.2,21.5 17.3,23.6 15.2,25.7 13.1,23.6" fill="#38bdf8" stroke="#ffffff" stroke-width="0.65"/>
     <polygon points="21.5,14.2 23.8,16.5 21.5,18.8 19.2,16.5" fill="#f472b6" stroke="#ffffff" stroke-width="0.75"/>
     <polygon points="31.2,24.8 33.3,26.9 31.2,29 29.1,26.9" fill="#fbbf24" stroke="#ffffff" stroke-width="0.65"/>`,
  ),
  // 45. Powderday / Firefly — 3D dust radiative transfer warm glowing shell + panchromatic UV-to-FIR prism + firefly optical sparks
  powderday: buildGlassIcon(
    'powderday',
    {
      bg0: '#4a1d11',
      bg1: '#1c1028',
      bg2: '#090916',
      glow: '#fb923c',
      rim0: '#fed7aa',
      rim1: '#f97316',
      bounce: '#38bdf8',
    },
    `<linearGradient id="hstk-powderday-sed" x1="0" y1="0" x2="1" y2="0">
       <stop offset="0%" stop-color="#38bdf8"/>
       <stop offset="42%" stop-color="#fde047"/>
       <stop offset="76%" stop-color="#fb923c"/>
       <stop offset="100%" stop-color="#ef4444"/>
     </linearGradient>
     <radialGradient id="hstk-powderday-dust" cx="50%" cy="50%" r="50%">
       <stop offset="0%" stop-color="#fff7ed" stop-opacity="0.95"/>
       <stop offset="45%" stop-color="#fb923c" stop-opacity="0.72"/>
       <stop offset="100%" stop-color="#7c2d12" stop-opacity="0"/>
     </radialGradient>`,
    `<ellipse cx="24" cy="23" rx="14.5" ry="9.5" fill="url(#hstk-powderday-dust)" transform="rotate(-16 24 23)"/>
     <ellipse cx="24" cy="23" rx="12" ry="4.8" fill="none" stroke="#fed7aa" stroke-opacity="0.55" stroke-width="1.2" transform="rotate(-16 24 23)"/>
     <path d="M 8 34 C 12 24, 15 16, 19 21 C 23 26, 26 27, 29 19 C 32 13, 36 16, 40 31" fill="none" stroke="url(#hstk-powderday-sed)" stroke-width="2.2" stroke-linecap="round"/>
     <circle cx="24" cy="23" r="3.1" fill="#ffffff"/>
     <circle cx="15" cy="18" r="1.5" fill="#7dd3fc"/>
     <circle cx="33.5" cy="16.5" r="1.7" fill="#fde047"/>
     <circle cx="36" cy="28" r="1.4" fill="#fb923c"/>`,
  ),
  // 44. Agama — Action-Angle Orbital Torus & Self-Consistent Galactic Potential
  agama: buildGlassIcon(
    'agama',
    {
      bg0: '#1c2359',
      bg1: '#0f163b',
      bg2: '#070b1e',
      glow: '#38bdf8',
      rim0: '#a5f3fc',
      rim1: '#818cf8',
      bounce: '#f59e0b',
    },
    `<linearGradient id="hstk-agama-torus" x1="8" y1="14" x2="40" y2="34" gradientUnits="userSpaceOnUse">
       <stop offset="0%" stop-color="#38bdf8"/>
       <stop offset="52%" stop-color="#818cf8"/>
       <stop offset="100%" stop-color="#fbbf24"/>
     </linearGradient>
     <linearGradient id="hstk-agama-orbit" x1="12" y1="36" x2="36" y2="12" gradientUnits="userSpaceOnUse">
       <stop offset="0%" stop-color="#67e8f9"/>
       <stop offset="55%" stop-color="#e0e7ff"/>
       <stop offset="100%" stop-color="#fcd34d"/>
     </linearGradient>
     <radialGradient id="hstk-agama-core" cx="24" cy="24.5" r="8.5" gradientUnits="userSpaceOnUse">
       <stop offset="0%" stop-color="#ffffff" stop-opacity="0.96"/>
       <stop offset="42%" stop-color="#93c5fd" stop-opacity="0.65"/>
       <stop offset="100%" stop-color="#6366f1" stop-opacity="0"/>
     </radialGradient>`,
    `<circle cx="24" cy="24.5" r="8.5" fill="url(#hstk-agama-core)"/>
     <ellipse cx="24" cy="24.5" rx="15.4" ry="6.2" transform="rotate(-16 24 24.5)" stroke="url(#hstk-agama-torus)" stroke-width="2.0" fill="none"/>
     <ellipse cx="24" cy="24.5" rx="13.2" ry="9.8" transform="rotate(24 24 24.5)" stroke="url(#hstk-agama-orbit)" stroke-opacity="0.78" stroke-width="1.45" fill="none"/>
     <ellipse cx="24" cy="24.5" rx="7.6" ry="13.6" transform="rotate(-8 24 24.5)" stroke="#bae6fd" stroke-opacity="0.58" stroke-width="1.15" stroke-dasharray="2.4 1.8" fill="none"/>
     <circle cx="24" cy="24.5" r="2.6" fill="#ffffff"/>
     <circle cx="36.2" cy="21.0" r="2.0" fill="#fde047" stroke="#ffffff" stroke-width="0.7"/>
     <circle cx="13.5" cy="29.4" r="1.7" fill="#67e8f9" stroke="#ffffff" stroke-width="0.65"/>`,
  ),
  // 42. grizli — Multi-PA Orthogonal Slitless Grism Dispersion Beams & Emission-Line Knots
  grizli: buildGlassIcon(
    'grizli',
    {
      bg0: '#161b48',
      bg1: '#0c1130',
      bg2: '#050819',
      glow: '#38bdf8',
      rim0: '#7dd3fc',
      rim1: '#fb7185',
      bounce: '#fbbf24',
    },
    `<linearGradient id="hstk-grizli-beam-r" x1="8" y1="24" x2="40" y2="24" gradientUnits="userSpaceOnUse">
       <stop offset="0%" stop-color="#38bdf8" stop-opacity="0.22"/>
       <stop offset="35%" stop-color="#38bdf8"/>
       <stop offset="68%" stop-color="#fbbf24"/>
       <stop offset="100%" stop-color="#fb7185"/>
     </linearGradient>
     <linearGradient id="hstk-grizli-beam-c" x1="24" y1="8" x2="24" y2="40" gradientUnits="userSpaceOnUse">
       <stop offset="0%" stop-color="#38bdf8" stop-opacity="0.2"/>
       <stop offset="45%" stop-color="#a78bfa"/>
       <stop offset="100%" stop-color="#fb7185"/>
     </linearGradient>
     <radialGradient id="hstk-grizli-gal" cx="24" cy="24" r="9" gradientUnits="userSpaceOnUse">
       <stop offset="0%" stop-color="#ffffff" stop-opacity="0.95"/>
       <stop offset="45%" stop-color="#38bdf8" stop-opacity="0.55"/>
       <stop offset="100%" stop-color="#6366f1" stop-opacity="0"/>
     </radialGradient>`,
    `<rect x="8.5" y="21.4" width="31" height="5.2" rx="2.6" fill="url(#hstk-grizli-beam-r)" fill-opacity="0.86"/>
     <rect x="21.4" y="8.5" width="5.2" height="31" rx="2.6" fill="url(#hstk-grizli-beam-c)" fill-opacity="0.72"/>
     <circle cx="24" cy="24" r="8.5" fill="url(#hstk-grizli-gal)"/>
     <circle cx="24" cy="24" r="2.2" fill="#ffffff"/>
     <circle cx="31.5" cy="24" r="2.1" fill="#fde047" stroke="#ffffff" stroke-width="0.75"/>
     <circle cx="36.2" cy="24" r="1.8" fill="#fb7185" stroke="#ffe4e6" stroke-width="0.7"/>
     <circle cx="24" cy="33.2" r="1.7" fill="#fb7185" stroke="#ffe4e6" stroke-width="0.7"/>
     <line x1="11" y1="15.5" x2="37" y2="12.5" stroke="#94a3b8" stroke-opacity="0.45" stroke-width="1" stroke-dasharray="2 2"/>`,
  ),
  // 47. yt-workbench — Native yt Multi-Code AMR Grid Slice & Cut Region Prism
  'yt-workbench': buildGlassIcon(
    'yt-workbench',
    {
      bg0: '#0f2942',
      bg1: '#0a1b2e',
      bg2: '#050d1a',
      glow: '#38bdf8',
      rim0: '#7dd3fc',
      rim1: '#34d399',
      bounce: '#fbbf24',
    },
    `<linearGradient id="hstk-yt-workbench-grid" x1="8" y1="10" x2="40" y2="38" gradientUnits="userSpaceOnUse">
       <stop offset="0%" stop-color="#38bdf8"/>
       <stop offset="52%" stop-color="#34d399"/>
       <stop offset="100%" stop-color="#fbbf24"/>
     </linearGradient>
     <linearGradient id="hstk-yt-workbench-slice" x1="10" y1="36" x2="38" y2="12" gradientUnits="userSpaceOnUse">
       <stop offset="0%" stop-color="#0ea5e9" stop-opacity="0.25"/>
       <stop offset="55%" stop-color="#34d399" stop-opacity="0.85"/>
       <stop offset="100%" stop-color="#fde047"/>
     </linearGradient>
     <radialGradient id="hstk-yt-workbench-core" cx="24" cy="24" r="10" gradientUnits="userSpaceOnUse">
       <stop offset="0%" stop-color="#ffffff" stop-opacity="0.95"/>
       <stop offset="48%" stop-color="#38bdf8" stop-opacity="0.55"/>
       <stop offset="100%" stop-color="#0284c7" stop-opacity="0"/>
     </radialGradient>`,
    `<rect x="10" y="10" width="28" height="28" rx="4" stroke="url(#hstk-yt-workbench-grid)" stroke-width="1.6" fill="none"/>
     <line x1="24" y1="10" x2="24" y2="38" stroke="#7dd3fc" stroke-opacity="0.5" stroke-width="1"/>
     <line x1="10" y1="24" x2="38" y2="24" stroke="#7dd3fc" stroke-opacity="0.5" stroke-width="1"/>
     <rect x="17" y="17" width="14" height="14" rx="2" stroke="url(#hstk-yt-workbench-slice)" stroke-width="1.4" fill="url(#hstk-yt-workbench-core)"/>
     <circle cx="24" cy="24" r="3" fill="#ffffff"/>`,
  ),
};

/**
 * Maps LabsHub catalog IDs, deepLinkLabIds, and shorthand aliases to their
 * canonical Dual-Engine Toolkit icon key.
 */
const TOOLKIT_ICON_ALIASES: Readonly<Record<string, ToolkitGlassIconId>> = {
  'msaexp-toolkit': 'msaexp',
  'nirspec-msa': 'msaexp',
  'grizli-toolkit': 'grizli',
  'grizli-grism': 'grizli',
  'wfss-grizli': 'grizli',
  'prospector-toolkit': 'prospector',
  'cloudy-toolkit': 'cloudy',
  trident: 'trident-yt',
  'trident-toolkit': 'trident-yt',
  'galfit-toolkit': 'galfit',
  'voigtfit-toolkit': 'voigtfit',
  'voigtfit-studio': 'voigtfit',
  'vpfit-toolkit': 'vpfit',
  'ppxf-toolkit': 'ppxf',
  'radex-toolkit': 'radex',
  'pyneb-toolkit': 'pyneb',
  'cigale-toolkit': 'cigale',
  'enzo-grackle-toolkit': 'enzo-grackle',
  'ramses-toolkit': 'ramses',
  'camb-class-toolkit': 'camb-class',
  'lenstronomy-toolkit': 'lenstronomy',
  'xspec-toolkit': 'xspec',
  'skirt-radmc3d-toolkit': 'skirt',
  'emcee-dynesty-toolkit': 'emcee-dynesty',
  'arepo-sublink-toolkit': 'arepo-sublink',
  'bagpipes-toolkit': 'bagpipes',
  'rockstar-toolkit': 'rockstar',
  'colossus-toolkit': 'colossus',
  'rebound-toolkit': 'rebound',
  'athena-toolkit': 'athena',
  'phoebe-toolkit': 'phoebe',
  'gizmo-fire-toolkit': 'gizmo-fire',
  'mesa-toolkit': 'mesa',
  'swift-swiftsimio': 'swift',
  'rbcodes-toolkit': 'rbcodes',
  'galax-toolkit': 'galax',
  'galax-jax': 'galax',
  'halox-toolkit': 'halox',
  'halox-jax': 'halox',
  'pyigm-toolkit': 'pyigm',
  'pianistpy-toolkit': 'pianistpy',
  'pianistpy-studio': 'pianistpy',
  'powderday-toolkit': 'powderday',
  'powderday-firefly': 'powderday',
  firefly: 'powderday',
  'linetools-toolkit': 'linetools',
  'rascas-toolkit': 'rascas',
  'rascas-colt': 'rascas',
  'colt': 'rascas',
  'smart-toolkit': 'smart',
  'smart-sed': 'smart',
  'ch-var-smart': 'smart',
  'galapy-toolkit': 'galapy',
  'galapy-sed': 'galapy',
  'thor-toolkit': 'thor',
  'thor-mcrt': 'thor',
  'dsps-toolkit': 'dsps',
  'dsps-diffstar': 'dsps',
  diffstar: 'dsps',
  'agama-toolkit': 'agama',
  'agama-studio': 'agama',
  yt: 'yt-workbench',
  'yt-studio': 'yt-workbench',
  'yt-gui': 'yt-workbench',
  'yt-workbench-toolkit': 'yt-workbench',
};

export function resolveToolkitGlassIconId(id: string): ToolkitGlassIconId | null {
  const key = id.trim().toLowerCase();
  if (Object.prototype.hasOwnProperty.call(TOOLKIT_GLASS_ICONS, key)) {
    return key as ToolkitGlassIconId;
  }
  if (Object.prototype.hasOwnProperty.call(TOOLKIT_ICON_ALIASES, key)) {
    return TOOLKIT_ICON_ALIASES[key];
  }
  return null;
}

export function hasToolkitGlassIcon(id: string): boolean {
  return resolveToolkitGlassIconId(id) !== null;
}

let nextGlassInstanceId = 0;

/**
 * Returns the bespoke glossy prismatic-glass SVG markup for a Dual-Engine Toolkit,
 * sized to `size` px (default 28px). Every invocation scopes its `<defs>` IDs with
 * a unique instance token so identical toolkits rendered simultaneously across
 * `StudioWorkspace`, `LabsHubModal`'s toolkit section, and the catalog grid never
 * collide on DOM `url(#...)` resolution (including when one container is hidden).
 * Returns an empty string if `id` does not correspond to a registered toolkit.
 */
export function getToolkitGlassIcon(id: string, size = 28): string {
  const resolved = resolveToolkitGlassIconId(id);
  if (!resolved) return '';
  const px = Number.isFinite(size) && size > 0 ? Math.max(1, Math.round(size)) : 28;
  const raw = TOOLKIT_GLASS_ICONS[resolved];
  const basePrefix = `hstk-${resolved}-`;
  const instancePrefix = `hstk-${resolved}-i${++nextGlassInstanceId}-`;
  return raw
    .split(`id="${basePrefix}`).join(`id="${instancePrefix}`)
    .split(`url(#${basePrefix}`).join(`url(#${instancePrefix}`)
    .replace(
      '<svg class="hs-tk-glass-svg"',
      `<svg class="hs-tk-glass-svg" width="${px}" height="${px}"`,
    );
}
