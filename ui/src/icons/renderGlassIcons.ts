/**
 * HaloSight Glossy Prismatic-Glass Icon System - Pack I2
 * (3D Render Studio Tabs, Camera Bookmarks, 2D Maps & Spectra Controls).
 *
 * Design architecture:
 * - Sculpted 32x32 liquid-glass squircle chassis balanced for BOTH Dark and Light themes
 * - Multi-stop chromatic ambient inner glow + tailored astrophysical/optical storytelling glyphs
 * - Crisp top specular reflection dome and prismatic bevel rim
 * - Every SVG `<defs>` ID is globally unique per icon (prefixed `hsr-<iconName>-...`)
 *   to guarantee zero `url(#...)` collisions across the DOM.
 */

export type RenderGlassIconName =
  // 3D Render Studio 6 tabs
  | 'ctrl-volume'
  | 'ctrl-stars-dust'
  | 'ctrl-camera'
  | 'ctrl-postfx'
  | 'ctrl-slice-overlays'
  | 'ctrl-presets'
  // Camera Bookmarks (9)
  | 'cam-face-on'
  | 'cam-edge-on'
  | 'cam-isometric'
  | 'cam-core-zoom'
  | 'cam-virial'
  | 'cam-cgm-wide'
  | 'cam-reset'
  | 'cam-orbit'
  | 'cam-turntable'
  // 2D Maps & Spectra Controls (14)
  | 'map-axis-xy'
  | 'map-axis-xz'
  | 'map-axis-yz'
  | 'map-pv-slit'
  | 'map-sightline'
  | 'map-colormap'
  | 'map-live-sync'
  | 'map-ifu-cube'
  | 'map-open-fits'
  | 'spec-lsf'
  | 'spec-voigt'
  | 'spec-frame-rest'
  | 'export-fits'
  | 'export-png';

interface GlassPalette {
  /** Top-left base glass tint */
  baseTop: string;
  /** Mid-body base glass tint */
  baseMid: string;
  /** Bottom-right base glass shadow */
  baseBot: string;
  /** Primary chromatic aura center */
  glowCore: string;
  /** Chromatic aura falloff */
  glowMid: string;
  /** Top-left bevel highlight */
  rimLight: string;
  /** Bottom-right bevel accent */
  rimAccent: string;
}

const PALETTES = {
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

function buildGlassIcon(
  name: RenderGlassIconName,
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
    `<clipPath id="${id('clip')}"><rect x="1.5" y="1.5" width="29" height="29" rx="8.2"/></clipPath>`,
    extraDefs,
    '</defs>',
    // Outer soft dark rim for crisp contrast on Light mode surfaces
    '<rect x="1.1" y="1.1" width="29.8" height="29.8" rx="8.6" fill="none" stroke="rgba(10,16,32,0.42)" stroke-width="0.8"/>',
    `<g clip-path="url(#${id('clip')})">`,
    `<rect x="1.5" y="1.5" width="29" height="29" rx="8.2" fill="url(#${id('bg')})"/>`,
    `<circle cx="16" cy="18.5" r="14.5" fill="url(#${id('glow')})"/>`,
    // Storytelling astrophysical / optical glyph
    `<g data-glass-layer="glyph">${glyphBody}</g>`,
    // Sculpted liquid-glass top specular dome + rim sheen
    `<path data-glass-layer="specular" d="M2.2 9.4C2.2 4.9 5.5 2.2 9.8 2.2H22.2C26.5 2.2 29.8 4.9 29.8 9.4V11.2C25.6 13.7 21 14.8 16 14.8C11 14.8 6.4 13.7 2.2 11.2Z" fill="url(#${id('spec')})"/>`,
    '<path d="M6.4 3.15H25.6" stroke="#ffffff" stroke-opacity="0.58" stroke-width="0.85" stroke-linecap="round"/>',
    '</g>',
    // Prismatic glass bevel frame
    `<rect x="1.65" y="1.65" width="28.7" height="28.7" rx="8.05" fill="none" stroke="url(#${id('rim')})" stroke-width="1.05"/>`,
    '</svg>',
  ].join('');
}

export const RENDER_GLASS_ICONS: Readonly<Record<RenderGlassIconName, string>> = {
  // =========================================================================
  // 3D Render Studio 6 Tabs
  // =========================================================================
  'ctrl-volume': buildGlassIcon(
    'ctrl-volume',
    PALETTES.cyanTeal,
    [
      '<linearGradient id="hsr-ctrl-volume-top" x1="0" y1="0" x2="1" y2="1">',
      '<stop offset="0%" stop-color="#a5f3fc" stop-opacity="0.85"/>',
      '<stop offset="100%" stop-color="#38bdf8" stop-opacity="0.38"/>',
      '</linearGradient>',
      '<linearGradient id="hsr-ctrl-volume-left" x1="0" y1="0" x2="1" y2="1">',
      '<stop offset="0%" stop-color="#38bdf8" stop-opacity="0.55"/>',
      '<stop offset="100%" stop-color="#6366f1" stop-opacity="0.35"/>',
      '</linearGradient>',
      '<linearGradient id="hsr-ctrl-volume-right" x1="0" y1="0" x2="1" y2="1">',
      '<stop offset="0%" stop-color="#22d3ee" stop-opacity="0.65"/>',
      '<stop offset="100%" stop-color="#0284c7" stop-opacity="0.4"/>',
      '</linearGradient>',
      '<radialGradient id="hsr-ctrl-volume-cloud" cx="0.5" cy="0.5" r="0.5">',
      '<stop offset="0%" stop-color="#ffffff" stop-opacity="0.95"/>',
      '<stop offset="42%" stop-color="#67e8f9" stop-opacity="0.82"/>',
      '<stop offset="82%" stop-color="#818cf8" stop-opacity="0.45"/>',
      '<stop offset="100%" stop-color="#818cf8" stop-opacity="0"/>',
      '</radialGradient>',
    ].join(''),
    [
      // Glowing volumetric gas cloud inside the cube
      '<ellipse cx="16" cy="16.4" rx="7.2" ry="5.6" fill="url(#hsr-ctrl-volume-cloud)"/>',
      '<circle cx="14.2" cy="15.2" r="2.6" fill="#e0f2fe" fill-opacity="0.65"/>',
      '<circle cx="18.1" cy="17.1" r="2.1" fill="#c4b5fd" fill-opacity="0.55"/>',
      // Translucent 3D isometric cube facets
      '<polygon points="16,6.4 24.4,11.2 16,15.9 7.6,11.2" fill="url(#hsr-ctrl-volume-top)" stroke="#e0f2fe" stroke-opacity="0.85" stroke-width="0.9" stroke-linejoin="round"/>',
      '<polygon points="7.6,11.2 16,15.9 16,25.5 7.6,20.7" fill="url(#hsr-ctrl-volume-left)" stroke="#7dd3fc" stroke-opacity="0.78" stroke-width="0.9" stroke-linejoin="round"/>',
      '<polygon points="24.4,11.2 16,15.9 16,25.5 24.4,20.7" fill="url(#hsr-ctrl-volume-right)" stroke="#a5f3fc" stroke-opacity="0.82" stroke-width="0.9" stroke-linejoin="round"/>',
      '<circle cx="16" cy="15.9" r="1.45" fill="#ffffff"/>',
    ].join(''),
  ),

  'ctrl-stars-dust': buildGlassIcon(
    'ctrl-stars-dust',
    PALETTES.roseNebula,
    [
      '<linearGradient id="hsr-ctrl-stars-dust-lane" x1="0" y1="1" x2="1" y2="0">',
      '<stop offset="0%" stop-color="#f97316" stop-opacity="0.88"/>',
      '<stop offset="48%" stop-color="#fbbf24" stop-opacity="0.82"/>',
      '<stop offset="100%" stop-color="#f472b6" stop-opacity="0.78"/>',
      '</linearGradient>',
      '<linearGradient id="hsr-ctrl-stars-dust-star1" x1="0" y1="0" x2="1" y2="1">',
      '<stop offset="0%" stop-color="#ffffff"/>',
      '<stop offset="100%" stop-color="#fde68a"/>',
      '</linearGradient>',
      '<linearGradient id="hsr-ctrl-stars-dust-star2" x1="0" y1="0" x2="1" y2="1">',
      '<stop offset="0%" stop-color="#ffffff"/>',
      '<stop offset="100%" stop-color="#7dd3fc"/>',
      '</linearGradient>',
    ].join(''),
    [
      // Warm diagonal dust lane ribbon
      '<path d="M5.5 23.6C9.5 18.2 14.5 15.2 26.5 9.6C23.4 16.4 18.4 20.6 8.2 25.4Z" fill="url(#hsr-ctrl-stars-dust-lane)" fill-opacity="0.72"/>',
      '<path d="M6.8 22.8C12 17.6 17.8 14.2 25.4 10.6" stroke="#fde68a" stroke-opacity="0.8" stroke-width="1.15" stroke-linecap="round" fill="none"/>',
      // Primary golden 4-point star
      '<path d="M12.5 7.4L13.7 11.4L17.7 12.6L13.7 13.8L12.5 17.8L11.3 13.8L7.3 12.6L11.3 11.4Z" fill="url(#hsr-ctrl-stars-dust-star1)"/>',
      // Secondary blue-white 4-point star
      '<path d="M21.4 15.6L22.2 18.2L24.8 19L22.2 19.8L21.4 22.4L20.6 19.8L18 19L20.6 18.2Z" fill="url(#hsr-ctrl-stars-dust-star2)"/>',
      // Cluster sparkles
      '<circle cx="22.8" cy="9.2" r="1.35" fill="#fbcfe8"/>',
      '<circle cx="9.6" cy="21.8" r="1.25" fill="#fcd34d"/>',
      '<circle cx="17.2" cy="9.5" r="0.95" fill="#bae6fd"/>',
    ].join(''),
  ),

  'ctrl-camera': buildGlassIcon(
    'ctrl-camera',
    PALETTES.sapphire,
    [
      '<radialGradient id="hsr-ctrl-camera-lens" cx="0.38" cy="0.36" r="0.65">',
      '<stop offset="0%" stop-color="#e0f2fe"/>',
      '<stop offset="32%" stop-color="#38bdf8"/>',
      '<stop offset="72%" stop-color="#1d4ed8"/>',
      '<stop offset="100%" stop-color="#0f172a"/>',
      '</radialGradient>',
      '<linearGradient id="hsr-ctrl-camera-orbit" x1="0" y1="0" x2="1" y2="1">',
      '<stop offset="0%" stop-color="#67e8f9"/>',
      '<stop offset="100%" stop-color="#c084fc"/>',
      '</linearGradient>',
    ].join(''),
    [
      // Orbital path arc wrapping the cinema lens
      '<ellipse cx="16" cy="16.5" rx="11.4" ry="5.1" transform="rotate(-24 16 16.5)" fill="none" stroke="url(#hsr-ctrl-camera-orbit)" stroke-width="1.45" stroke-opacity="0.9"/>',
      // Sapphire cinema lens housing
      '<circle cx="16" cy="16.2" r="7.2" fill="#0c1936" stroke="#93c5fd" stroke-width="1.2"/>',
      '<circle cx="16" cy="16.2" r="5.3" fill="url(#hsr-ctrl-camera-lens)"/>',
      '<circle cx="16" cy="16.2" r="2.2" fill="#091124" stroke="#7dd3fc" stroke-width="0.9"/>',
      // Specular optical glints on the lens glass
      '<circle cx="13.7" cy="13.9" r="1.35" fill="#ffffff" fill-opacity="0.92"/>',
      '<circle cx="18.2" cy="18.2" r="0.7" fill="#a5f3fc" fill-opacity="0.85"/>',
      // Orbiting camera node
      '<circle cx="25.2" cy="12.2" r="1.75" fill="#fde68a" stroke="#ffffff" stroke-width="0.65"/>',
    ].join(''),
  ),

  'ctrl-postfx': buildGlassIcon(
    'ctrl-postfx',
    PALETTES.prismViolet,
    [
      '<radialGradient id="hsr-ctrl-postfx-bloom" cx="0.5" cy="0.5" r="0.5">',
      '<stop offset="0%" stop-color="#ffffff"/>',
      '<stop offset="30%" stop-color="#fde68a" stop-opacity="0.95"/>',
      '<stop offset="65%" stop-color="#f472b6" stop-opacity="0.65"/>',
      '<stop offset="100%" stop-color="#38bdf8" stop-opacity="0"/>',
      '</radialGradient>',
      '<linearGradient id="hsr-ctrl-postfx-prism" x1="0" y1="0" x2="1" y2="1">',
      '<stop offset="0%" stop-color="#38bdf8"/>',
      '<stop offset="50%" stop-color="#e879f9"/>',
      '<stop offset="100%" stop-color="#fbbf24"/>',
      '</linearGradient>',
    ].join(''),
    [
      // Concentric chromatic bloom halo
      '<circle cx="16" cy="16.2" r="9.8" fill="url(#hsr-ctrl-postfx-bloom)"/>',
      '<circle cx="16" cy="16.2" r="8.2" fill="none" stroke="url(#hsr-ctrl-postfx-prism)" stroke-width="1.2" stroke-opacity="0.82"/>',
      // Horizontal anamorphic lens flare streak
      '<path d="M5 16.2L16 14.7L27 16.2L16 17.7Z" fill="#a5f3fc" fill-opacity="0.85"/>',
      // Primary 4-point prismatic tone-map star
      '<path d="M16 6.2L17.9 14.3L26 16.2L17.9 18.1L16 26.2L14.1 18.1L6 16.2L14.1 14.3Z" fill="#ffffff" fill-opacity="0.95"/>',
      '<circle cx="16" cy="16.2" r="2.4" fill="#fef08a"/>',
    ].join(''),
  ),

  'ctrl-slice-overlays': buildGlassIcon(
    'ctrl-slice-overlays',
    PALETTES.cyanTeal,
    [
      '<radialGradient id="hsr-ctrl-slice-overlays-sphere" cx="0.38" cy="0.32" r="0.68">',
      '<stop offset="0%" stop-color="#bae6fd" stop-opacity="0.72"/>',
      '<stop offset="55%" stop-color="#38bdf8" stop-opacity="0.28"/>',
      '<stop offset="100%" stop-color="#6366f1" stop-opacity="0.12"/>',
      '</radialGradient>',
      '<linearGradient id="hsr-ctrl-slice-overlays-slab" x1="0" y1="0" x2="1" y2="1">',
      '<stop offset="0%" stop-color="#22d3ee" stop-opacity="0.88"/>',
      '<stop offset="100%" stop-color="#818cf8" stop-opacity="0.62"/>',
      '</linearGradient>',
    ].join(''),
    [
      // Translucent virial sphere
      '<circle cx="16" cy="16" r="8.8" fill="url(#hsr-ctrl-slice-overlays-sphere)" stroke="#7dd3fc" stroke-opacity="0.78" stroke-width="1" stroke-dasharray="2.4 1.8"/>',
      // Clipped 3D wireframe slab plane cutting through sphere
      '<polygon points="6.2,17.4 15.8,11.6 25.8,15.4 16.2,21.2" fill="url(#hsr-ctrl-slice-overlays-slab)" stroke="#e0f2fe" stroke-width="1.05" stroke-linejoin="round"/>',
      // Cross-section ring on the slab
      '<ellipse cx="16" cy="16.4" rx="4.4" ry="2.1" transform="rotate(-8 16 16.4)" fill="#ffffff" fill-opacity="0.28" stroke="#fef08a" stroke-width="1"/>',
      '<circle cx="16" cy="16.4" r="1.3" fill="#ffffff"/>',
    ].join(''),
  ),

  'ctrl-presets': buildGlassIcon(
    'ctrl-presets',
    PALETTES.amberGold,
    [
      '<linearGradient id="hsr-ctrl-presets-gem1" x1="0" y1="0" x2="1" y2="1">',
      '<stop offset="0%" stop-color="#fef9c3"/>',
      '<stop offset="48%" stop-color="#fbbf24"/>',
      '<stop offset="100%" stop-color="#ea580c"/>',
      '</linearGradient>',
      '<linearGradient id="hsr-ctrl-presets-gem2" x1="1" y1="0" x2="0" y2="1">',
      '<stop offset="0%" stop-color="#ffffff" stop-opacity="0.92"/>',
      '<stop offset="100%" stop-color="#f59e0b" stop-opacity="0.45"/>',
      '</linearGradient>',
    ].join(''),
    [
      // Golden faceted star-gem polygon
      '<polygon points="16,5.8 23.6,12.2 20.8,24.2 11.2,24.2 8.4,12.2" fill="url(#hsr-ctrl-presets-gem1)" stroke="#fef08a" stroke-width="1" stroke-linejoin="round"/>',
      // Inner crown facet highlights
      '<polygon points="16,5.8 20.1,12.6 16,16.4 11.9,12.6" fill="url(#hsr-ctrl-presets-gem2)"/>',
      '<path d="M8.4 12.2H23.6M16 16.4V24.2M11.9 12.6L11.2 24.2M20.1 12.6L20.8 24.2" stroke="#fef9c3" stroke-opacity="0.65" stroke-width="0.8"/>',
      '<circle cx="24.2" cy="8.2" r="1.2" fill="#fef08a"/>',
      '<circle cx="7.6" cy="21.4" r="0.95" fill="#fdba74"/>',
    ].join(''),
  ),

  // =========================================================================
  // Camera Bookmarks (9)
  // =========================================================================
  'cam-face-on': buildGlassIcon(
    'cam-face-on',
    PALETTES.sapphire,
    [
      '<radialGradient id="hsr-cam-face-on-core" cx="0.5" cy="0.5" r="0.5">',
      '<stop offset="0%" stop-color="#ffffff"/>',
      '<stop offset="45%" stop-color="#fde68a"/>',
      '<stop offset="100%" stop-color="#38bdf8" stop-opacity="0"/>',
      '</radialGradient>',
    ].join(''),
    [
      // Face-on spiral galaxy arms
      '<circle cx="16" cy="16.2" r="9.6" fill="none" stroke="#7dd3fc" stroke-opacity="0.42" stroke-width="0.9"/>',
      '<path d="M16 16.2C18.8 11.4 24.2 12.2 23.6 17.6C23 22 17.8 24.6 12.6 23.2" fill="none" stroke="#38bdf8" stroke-width="1.8" stroke-linecap="round"/>',
      '<path d="M16 16.2C13.2 21 7.8 20.2 8.4 14.8C9 10.4 14.2 7.8 19.4 9.2" fill="none" stroke="#a5f3fc" stroke-width="1.8" stroke-linecap="round"/>',
      '<circle cx="16" cy="16.2" r="4.6" fill="url(#hsr-cam-face-on-core)"/>',
      '<circle cx="16" cy="16.2" r="1.7" fill="#ffffff"/>',
    ].join(''),
  ),

  'cam-edge-on': buildGlassIcon(
    'cam-edge-on',
    PALETTES.amberGold,
    [
      '<linearGradient id="hsr-cam-edge-on-disk" x1="0" y1="0.5" x2="1" y2="0.5">',
      '<stop offset="0%" stop-color="#38bdf8" stop-opacity="0.15"/>',
      '<stop offset="30%" stop-color="#fde68a"/>',
      '<stop offset="50%" stop-color="#ffffff"/>',
      '<stop offset="70%" stop-color="#fde68a"/>',
      '<stop offset="100%" stop-color="#38bdf8" stop-opacity="0.15"/>',
      '</linearGradient>',
      '<linearGradient id="hsr-cam-edge-on-plume" x1="0.5" y1="0" x2="0.5" y2="1">',
      '<stop offset="0%" stop-color="#38bdf8" stop-opacity="0.08"/>',
      '<stop offset="50%" stop-color="#c084fc" stop-opacity="0.55"/>',
      '<stop offset="100%" stop-color="#38bdf8" stop-opacity="0.08"/>',
      '</linearGradient>',
    ].join(''),
    [
      // Bipolar CGM halo outflow cones
      '<path d="M11.6 7.4L16 15.8L20.4 7.4Z" fill="url(#hsr-cam-edge-on-plume)"/>',
      '<path d="M11.6 25L16 16.6L20.4 25Z" fill="url(#hsr-cam-edge-on-plume)"/>',
      // Edge-on thin galactic disk + warm bulge
      '<ellipse cx="16" cy="16.2" rx="11" ry="2.2" fill="url(#hsr-cam-edge-on-disk)"/>',
      '<ellipse cx="16" cy="16.2" rx="4.2" ry="3.1" fill="#fef08a" fill-opacity="0.72"/>',
      '<line x1="6.2" y1="16.2" x2="25.8" y2="16.2" stroke="#7c2d12" stroke-opacity="0.55" stroke-width="0.9" stroke-linecap="round"/>',
      '<circle cx="16" cy="16.2" r="1.4" fill="#ffffff"/>',
    ].join(''),
  ),

  'cam-isometric': buildGlassIcon(
    'cam-isometric',
    PALETTES.prismViolet,
    [
      '<linearGradient id="hsr-cam-isometric-disk" x1="0" y1="0" x2="1" y2="1">',
      '<stop offset="0%" stop-color="#67e8f9"/>',
      '<stop offset="100%" stop-color="#a855f7"/>',
      '</linearGradient>',
    ].join(''),
    [
      // Isometric wireframe bounding hexagon
      '<polygon points="16,6.4 24.4,11.2 24.4,20.8 16,25.6 7.6,20.8 7.6,11.2" fill="none" stroke="#c4b5fd" stroke-opacity="0.65" stroke-width="1.05" stroke-linejoin="round"/>',
      // 3D triad axes from center
      '<path d="M16 16V7.6" stroke="#67e8f9" stroke-width="1.35" stroke-linecap="round"/>',
      '<path d="M16 16L23.2 20.2" stroke="#fbbf24" stroke-width="1.35" stroke-linecap="round"/>',
      '<path d="M16 16L8.8 20.2" stroke="#f472b6" stroke-width="1.35" stroke-linecap="round"/>',
      // Tilted galaxy disk in center
      '<ellipse cx="16" cy="16" rx="5.4" ry="2.4" transform="rotate(-18 16 16)" fill="url(#hsr-cam-isometric-disk)" fill-opacity="0.72" stroke="#ffffff" stroke-opacity="0.75" stroke-width="0.8"/>',
      '<circle cx="16" cy="16" r="1.3" fill="#ffffff"/>',
    ].join(''),
  ),

  'cam-core-zoom': buildGlassIcon(
    'cam-core-zoom',
    PALETTES.amberGold,
    [
      '<radialGradient id="hsr-cam-core-zoom-nuc" cx="0.5" cy="0.5" r="0.5">',
      '<stop offset="0%" stop-color="#ffffff"/>',
      '<stop offset="45%" stop-color="#fbbf24"/>',
      '<stop offset="100%" stop-color="#f97316" stop-opacity="0"/>',
      '</radialGradient>',
    ].join(''),
    [
      // Precision telephoto corner brackets
      '<path d="M7.5 11.4V8.2H10.7M21.3 8.2H24.5V11.4M24.5 21V24.2H21.3M10.7 24.2H7.5V21" fill="none" stroke="#7dd3fc" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round"/>',
      // Optical zoom reticle ring + blazing galactic core
      '<circle cx="16" cy="16.2" r="5.6" fill="url(#hsr-cam-core-zoom-nuc)"/>',
      '<circle cx="16" cy="16.2" r="5.2" fill="none" stroke="#fde68a" stroke-width="1.1"/>',
      '<path d="M16 9.4V11.6M16 20.8V23M9.2 16.2H11.4M20.6 16.2H22.8" stroke="#ffffff" stroke-opacity="0.85" stroke-width="1.1" stroke-linecap="round"/>',
      '<circle cx="16" cy="16.2" r="1.8" fill="#ffffff"/>',
    ].join(''),
  ),

  'cam-virial': buildGlassIcon(
    'cam-virial',
    PALETTES.cyanTeal,
    [
      '<radialGradient id="hsr-cam-virial-halo" cx="0.5" cy="0.5" r="0.5">',
      '<stop offset="0%" stop-color="#67e8f9" stop-opacity="0.45"/>',
      '<stop offset="70%" stop-color="#0ea5e9" stop-opacity="0.18"/>',
      '<stop offset="100%" stop-color="#0ea5e9" stop-opacity="0"/>',
      '</radialGradient>',
    ].join(''),
    [
      // Virial sphere R_vir
      '<circle cx="16" cy="16.2" r="9.6" fill="url(#hsr-cam-virial-halo)" stroke="#67e8f9" stroke-width="1.35" stroke-dasharray="3.2 2"/>',
      '<circle cx="16" cy="16.2" r="5.2" fill="none" stroke="#bae6fd" stroke-opacity="0.55" stroke-width="0.9"/>',
      // Radial arrow from core to R_vir
      '<line x1="16" y1="16.2" x2="23.4" y2="10.4" stroke="#fde68a" stroke-width="1.4" stroke-linecap="round"/>',
      '<path d="M20.8 10.1L23.7 10.1L23.2 12.9" fill="none" stroke="#fde68a" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/>',
      '<circle cx="16" cy="16.2" r="2" fill="#ffffff"/>',
    ].join(''),
  ),

  'cam-cgm-wide': buildGlassIcon(
    'cam-cgm-wide',
    PALETTES.prismViolet,
    [
      '<radialGradient id="hsr-cam-cgm-wide-halo" cx="0.5" cy="0.5" r="0.5">',
      '<stop offset="0%" stop-color="#ffffff"/>',
      '<stop offset="28%" stop-color="#38bdf8" stop-opacity="0.72"/>',
      '<stop offset="68%" stop-color="#a855f7" stop-opacity="0.34"/>',
      '<stop offset="100%" stop-color="#6366f1" stop-opacity="0"/>',
      '</radialGradient>',
    ].join(''),
    [
      // Cosmic web filaments flowing into the wide CGM halo
      '<path d="M5.4 9.2Q11.2 13.6 16 16.2Q21.6 18.8 26.8 23.2" fill="none" stroke="#a5f3fc" stroke-opacity="0.65" stroke-width="1.15" stroke-linecap="round"/>',
      '<path d="M26.2 8.8Q20.4 13.2 16 16.2Q10.8 19.6 5.8 23.6" fill="none" stroke="#e879f9" stroke-opacity="0.62" stroke-width="1.15" stroke-linecap="round"/>',
      // Expansive multiphase CGM cloud
      '<circle cx="16" cy="16.2" r="8.6" fill="url(#hsr-cam-cgm-wide-halo)"/>',
      '<circle cx="16" cy="16.2" r="2" fill="#ffffff"/>',
      '<circle cx="9.2" cy="11.2" r="1.1" fill="#fde68a"/>',
      '<circle cx="22.8" cy="21" r="1.1" fill="#7dd3fc"/>',
    ].join(''),
  ),

  'cam-reset': buildGlassIcon(
    'cam-reset',
    PALETTES.sapphire,
    [
      '<linearGradient id="hsr-cam-reset-arc" x1="0" y1="0" x2="1" y2="1">',
      '<stop offset="0%" stop-color="#a5f3fc"/>',
      '<stop offset="100%" stop-color="#38bdf8"/>',
      '</linearGradient>',
    ].join(''),
    [
      // 270-degree circular return arrow
      '<path d="M22.8 13.6A7.4 7.4 0 1 0 23.2 18.2" fill="none" stroke="url(#hsr-cam-reset-arc)" stroke-width="2.1" stroke-linecap="round"/>',
      '<polygon points="24.2,9.8 24.4,15 19.5,13.9" fill="#e0f2fe"/>',
      // Central reference star
      '<circle cx="16" cy="16.2" r="2.2" fill="#fde68a" stroke="#ffffff" stroke-width="0.7"/>',
    ].join(''),
  ),

  'cam-orbit': buildGlassIcon(
    'cam-orbit',
    PALETTES.sapphire,
    [
      '<linearGradient id="hsr-cam-orbit-t1" x1="0" y1="0" x2="1" y2="1">',
      '<stop offset="0%" stop-color="#67e8f9"/>',
      '<stop offset="100%" stop-color="#38bdf8"/>',
      '</linearGradient>',
      '<linearGradient id="hsr-cam-orbit-t2" x1="0" y1="1" x2="1" y2="0">',
      '<stop offset="0%" stop-color="#c084fc"/>',
      '<stop offset="100%" stop-color="#f472b6"/>',
      '</linearGradient>',
    ].join(''),
    [
      // Intersecting 3D orbital tracks
      '<ellipse cx="16" cy="16.2" rx="10.2" ry="4.4" transform="rotate(-30 16 16.2)" fill="none" stroke="url(#hsr-cam-orbit-t1)" stroke-width="1.45"/>',
      '<ellipse cx="16" cy="16.2" rx="10.2" ry="4.4" transform="rotate(30 16 16.2)" fill="none" stroke="url(#hsr-cam-orbit-t2)" stroke-width="1.35" stroke-opacity="0.88"/>',
      // Central orb + orbiting camera satellite
      '<circle cx="16" cy="16.2" r="3" fill="#ffffff" fill-opacity="0.92"/>',
      '<circle cx="16" cy="16.2" r="1.5" fill="#38bdf8"/>',
      '<circle cx="24.4" cy="11.4" r="1.85" fill="#fde68a" stroke="#ffffff" stroke-width="0.65"/>',
    ].join(''),
  ),

  'cam-turntable': buildGlassIcon(
    'cam-turntable',
    PALETTES.emeraldSync,
    [
      '<linearGradient id="hsr-cam-turntable-ring" x1="0" y1="0" x2="1" y2="0">',
      '<stop offset="0%" stop-color="#34d399"/>',
      '<stop offset="50%" stop-color="#67e8f9"/>',
      '<stop offset="100%" stop-color="#34d399"/>',
      '</linearGradient>',
    ].join(''),
    [
      // Central floating 3D galaxy halo above the turntable
      '<ellipse cx="16" cy="12.6" rx="5.2" ry="2.2" fill="#a7f3d0" fill-opacity="0.72" stroke="#ffffff" stroke-width="0.8"/>',
      '<circle cx="16" cy="12.6" r="1.4" fill="#ffffff"/>',
      // Horizontal turntable orbital ring with motion arrowheads
      '<path d="M7.2 19.2C7.2 21.8 11.1 23.6 16 23.6C20.9 23.6 24.8 21.8 24.8 19.2" fill="none" stroke="url(#hsr-cam-turntable-ring)" stroke-width="2" stroke-linecap="round"/>',
      '<path d="M24.8 19.2C24.8 17.5 23 16.1 20.4 15.4" fill="none" stroke="#67e8f9" stroke-opacity="0.55" stroke-width="1.3" stroke-linecap="round"/>',
      '<path d="M7.2 19.2C7.2 17.5 9 16.1 11.6 15.4" fill="none" stroke="#67e8f9" stroke-opacity="0.55" stroke-width="1.3" stroke-linecap="round"/>',
      '<polygon points="18.2,23.6 14.4,21.5 14.4,25.7" fill="#ecfdf5"/>',
    ].join(''),
  ),

  // =========================================================================
  // 2D Maps & Spectra Controls (12)
  // =========================================================================
  'map-axis-xy': buildGlassIcon(
    'map-axis-xy',
    PALETTES.sapphire,
    [
      '<radialGradient id="hsr-map-axis-xy-blob" cx="0.5" cy="0.5" r="0.5">',
      '<stop offset="0%" stop-color="#fde68a"/>',
      '<stop offset="55%" stop-color="#38bdf8" stop-opacity="0.75"/>',
      '<stop offset="100%" stop-color="#38bdf8" stop-opacity="0"/>',
      '</radialGradient>',
    ].join(''),
    [
      // 2D XY projection frame + density contour
      '<rect x="8.2" y="7.2" width="16.4" height="16.4" rx="2.4" fill="#0f2547" fill-opacity="0.65" stroke="#7dd3fc" stroke-opacity="0.55" stroke-width="0.9"/>',
      '<circle cx="16.4" cy="15.4" r="5.6" fill="url(#hsr-map-axis-xy-blob)"/>',
      '<circle cx="16.4" cy="15.4" r="3.1" fill="none" stroke="#e0f2fe" stroke-opacity="0.78" stroke-width="0.85"/>',
      // Crisp X and Y axes
      '<path d="M8.2 7.2V23.6H24.6" fill="none" stroke="#67e8f9" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>',
      '<polygon points="8.2,5.8 6.7,8.4 9.7,8.4" fill="#a5f3fc"/>',
      '<polygon points="26,23.6 23.4,22.1 23.4,25.1" fill="#fde68a"/>',
    ].join(''),
  ),

  'map-axis-xz': buildGlassIcon(
    'map-axis-xz',
    PALETTES.cyanTeal,
    [
      '<linearGradient id="hsr-map-axis-xz-slab" x1="0" y1="0.5" x2="1" y2="0.5">',
      '<stop offset="0%" stop-color="#22d3ee" stop-opacity="0.2"/>',
      '<stop offset="50%" stop-color="#fde68a"/>',
      '<stop offset="100%" stop-color="#22d3ee" stop-opacity="0.2"/>',
      '</linearGradient>',
    ].join(''),
    [
      // 2D XZ edge-on projection frame
      '<rect x="8.2" y="7.2" width="16.4" height="16.4" rx="2.4" fill="#0d2838" fill-opacity="0.65" stroke="#5eead4" stroke-opacity="0.55" stroke-width="0.9"/>',
      '<ellipse cx="16.4" cy="15.4" rx="6.6" ry="1.8" fill="url(#hsr-map-axis-xz-slab)"/>',
      '<ellipse cx="16.4" cy="15.4" rx="2.4" ry="4.8" fill="#67e8f9" fill-opacity="0.34"/>',
      // Crisp X and Z axes
      '<path d="M8.2 7.2V23.6H24.6" fill="none" stroke="#5eead4" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>',
      '<polygon points="8.2,5.8 6.7,8.4 9.7,8.4" fill="#c4b5fd"/>',
      '<polygon points="26,23.6 23.4,22.1 23.4,25.1" fill="#fde68a"/>',
    ].join(''),
  ),

  'map-axis-yz': buildGlassIcon(
    'map-axis-yz',
    PALETTES.prismViolet,
    [
      '<radialGradient id="hsr-map-axis-yz-halo" cx="0.5" cy="0.5" r="0.5">',
      '<stop offset="0%" stop-color="#f472b6"/>',
      '<stop offset="55%" stop-color="#a855f7" stop-opacity="0.65"/>',
      '<stop offset="100%" stop-color="#6366f1" stop-opacity="0"/>',
      '</radialGradient>',
    ].join(''),
    [
      // 2D YZ cross-section frame
      '<rect x="8.2" y="7.2" width="16.4" height="16.4" rx="2.4" fill="#1e143c" fill-opacity="0.68" stroke="#c4b5fd" stroke-opacity="0.55" stroke-width="0.9"/>',
      '<ellipse cx="16.4" cy="15.4" rx="4.2" ry="5.6" fill="url(#hsr-map-axis-yz-halo)"/>',
      '<ellipse cx="16.4" cy="15.4" rx="2" ry="3.2" fill="none" stroke="#fbcfe8" stroke-width="0.85"/>',
      // Crisp Y and Z axes
      '<path d="M8.2 7.2V23.6H24.6" fill="none" stroke="#c084fc" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>',
      '<polygon points="8.2,5.8 6.7,8.4 9.7,8.4" fill="#c4b5fd"/>',
      '<polygon points="26,23.6 23.4,22.1 23.4,25.1" fill="#a5f3fc"/>',
    ].join(''),
  ),

  'map-pv-slit': buildGlassIcon(
    'map-pv-slit',
    PALETTES.amberGold,
    [
      '<linearGradient id="hsr-map-pv-slit-beam" x1="0" y1="1" x2="1" y2="0">',
      '<stop offset="0%" stop-color="#f97316"/>',
      '<stop offset="50%" stop-color="#fef08a"/>',
      '<stop offset="100%" stop-color="#38bdf8"/>',
      '</linearGradient>',
    ].join(''),
    [
      // Subtle 2D velocity contour background
      '<ellipse cx="16" cy="16.2" rx="8.6" ry="5.4" transform="rotate(-32 16 16.2)" fill="#38bdf8" fill-opacity="0.24" stroke="#7dd3fc" stroke-opacity="0.52" stroke-width="0.9"/>',
      // Spectroscopic PV extraction slit + end ticks
      '<line x1="7.4" y1="24.2" x2="24.6" y2="8.2" stroke="url(#hsr-map-pv-slit-beam)" stroke-width="2.4" stroke-linecap="round"/>',
      '<line x1="7.4" y1="24.2" x2="24.6" y2="8.2" stroke="#ffffff" stroke-opacity="0.82" stroke-width="0.8" stroke-linecap="round" stroke-dasharray="2.5 2"/>',
      '<circle cx="8.6" cy="23.1" r="1.6" fill="#fbbf24" stroke="#ffffff" stroke-width="0.65"/>',
      '<circle cx="23.4" cy="9.3" r="1.6" fill="#67e8f9" stroke="#ffffff" stroke-width="0.65"/>',
    ].join(''),
  ),

  'map-sightline': buildGlassIcon(
    'map-sightline',
    PALETTES.cyanTeal,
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
      // Layered CGM halo pierced by QSO sightline
      '<circle cx="17.2" cy="17.2" r="8.2" fill="url(#hsr-map-sightline-halo)" stroke="#a5f3fc" stroke-opacity="0.5" stroke-width="0.9"/>',
      '<circle cx="17.2" cy="17.2" r="3.6" fill="none" stroke="#e9d5ff" stroke-opacity="0.72" stroke-width="0.85"/>',
      // Piercing QSO sightline ray
      '<line x1="6.2" y1="8.4" x2="25.6" y2="23.8" stroke="url(#hsr-map-sightline-ray)" stroke-width="1.9" stroke-linecap="round"/>',
      // Background QSO star + absorption intersection nodes
      '<path d="M7.2 6.2L7.9 8.1L9.8 8.8L7.9 9.5L7.2 11.4L6.5 9.5L4.6 8.8L6.5 8.1Z" fill="#fef08a"/>',
      '<circle cx="14.2" cy="14.8" r="1.45" fill="#67e8f9" stroke="#ffffff" stroke-width="0.6"/>',
      '<circle cx="19.6" cy="19.1" r="1.45" fill="#f472b6" stroke="#ffffff" stroke-width="0.6"/>',
    ].join(''),
  ),

  'map-colormap': buildGlassIcon(
    'map-colormap',
    PALETTES.prismViolet,
    [
      '<linearGradient id="hsr-map-colormap-lut" x1="0" y1="0.5" x2="1" y2="0.5">',
      '<stop offset="0%" stop-color="#312e81"/>',
      '<stop offset="28%" stop-color="#a855f7"/>',
      '<stop offset="56%" stop-color="#f43f5e"/>',
      '<stop offset="80%" stop-color="#fbbf24"/>',
      '<stop offset="100%" stop-color="#e0f2fe"/>',
      '</linearGradient>',
    ].join(''),
    [
      // Spectral colormap swatch bar with scale ticks
      '<rect x="5.4" y="11.2" width="21.2" height="9.6" rx="4.8" fill="url(#hsr-map-colormap-lut)" stroke="#ffffff" stroke-opacity="0.82" stroke-width="1.05"/>',
      // Inner glass reflection streak on the LUT pill
      '<path d="M9.6 13.3H22.4" stroke="#ffffff" stroke-opacity="0.55" stroke-width="1.15" stroke-linecap="round"/>',
      // Precision calibration ticks underneath
      '<path d="M8.5 23.2V25M13.5 23.2V24.6M18.5 23.2V24.6M23.5 23.2V25" stroke="#bae6fd" stroke-opacity="0.85" stroke-width="1.1" stroke-linecap="round"/>',
    ].join(''),
  ),

  'map-live-sync': buildGlassIcon(
    'map-live-sync',
    PALETTES.emeraldSync,
    [
      '<linearGradient id="hsr-map-live-sync-a" x1="0" y1="0" x2="1" y2="1">',
      '<stop offset="0%" stop-color="#6ee7b7"/>',
      '<stop offset="100%" stop-color="#22d3ee"/>',
      '</linearGradient>',
    ].join(''),
    [
      // Dual live sync orbital arcs
      '<path d="M8.4 14.4A8 8 0 0 1 22.2 10.6" fill="none" stroke="url(#hsr-map-live-sync-a)" stroke-width="2" stroke-linecap="round"/>',
      '<polygon points="23.8,12.8 23.2,8.2 19,10.2" fill="#a7f3d0"/>',
      '<path d="M23.6 18A8 8 0 0 1 9.8 21.8" fill="none" stroke="url(#hsr-map-live-sync-a)" stroke-width="2" stroke-linecap="round"/>',
      '<polygon points="8.2,19.6 8.8,24.2 13,22.2" fill="#67e8f9"/>',
      // Live pulsing telemetry beacon
      '<circle cx="16" cy="16.2" r="3.8" fill="#34d399" fill-opacity="0.34"/>',
      '<circle cx="16" cy="16.2" r="2.1" fill="#ecfdf5" stroke="#34d399" stroke-width="0.8"/>',
    ].join(''),
  ),

  'spec-lsf': buildGlassIcon(
    'spec-lsf',
    PALETTES.sapphire,
    [
      '<linearGradient id="hsr-spec-lsf-fill" x1="0.5" y1="0" x2="0.5" y2="1">',
      '<stop offset="0%" stop-color="#67e8f9" stop-opacity="0.82"/>',
      '<stop offset="100%" stop-color="#38bdf8" stop-opacity="0.08"/>',
      '</linearGradient>',
    ].join(''),
    [
      // Gaussian / COS LSF kernel bell curve
      '<path d="M5.6 23.2C9.8 23.2 11.8 8.4 16 8.4C20.2 8.4 22.2 23.2 26.4 23.2Z" fill="url(#hsr-spec-lsf-fill)"/>',
      '<path d="M5.6 23.2C9.8 23.2 11.8 8.4 16 8.4C20.2 8.4 22.2 23.2 26.4 23.2" fill="none" stroke="#e0f2fe" stroke-width="1.65" stroke-linecap="round"/>',
      // FWHM caliper bar
      '<line x1="11.2" y1="15.8" x2="20.8" y2="15.8" stroke="#fde68a" stroke-width="1.35" stroke-linecap="round"/>',
      '<circle cx="11.2" cy="15.8" r="1.25" fill="#fde68a"/>',
      '<circle cx="20.8" cy="15.8" r="1.25" fill="#fde68a"/>',
    ].join(''),
  ),

  'spec-voigt': buildGlassIcon(
    'spec-voigt',
    PALETTES.emeraldSync,
    [
      '<linearGradient id="hsr-spec-voigt-trough" x1="0.5" y1="0" x2="0.5" y2="1">',
      '<stop offset="0%" stop-color="#34d399" stop-opacity="0.1"/>',
      '<stop offset="100%" stop-color="#fbbf24" stop-opacity="0.62"/>',
      '</linearGradient>',
    ].join(''),
    [
      // Normalized continuum baseline
      '<line x1="5.6" y1="10.4" x2="26.4" y2="10.4" stroke="#a7f3d0" stroke-opacity="0.6" stroke-width="1" stroke-dasharray="2 1.8"/>',
      // Voigt absorption trough with damping wings
      '<path d="M5.6 10.6C9.6 10.8 11.8 12.2 13.4 18.4C14.6 23.2 17.4 23.2 18.6 18.4C20.2 12.2 22.4 10.8 26.4 10.6Z" fill="url(#hsr-spec-voigt-trough)"/>',
      '<path d="M5.6 10.6C9.6 10.8 11.8 12.2 13.4 18.4C14.6 23.2 17.4 23.2 18.6 18.4C20.2 12.2 22.4 10.8 26.4 10.6" fill="none" stroke="#fde68a" stroke-width="1.75" stroke-linecap="round"/>',
      // Fitted line-center velocity marker
      '<line x1="16" y1="8.8" x2="16" y2="24.2" stroke="#6ee7b7" stroke-opacity="0.85" stroke-width="1" stroke-linecap="round"/>',
      '<circle cx="16" cy="22.1" r="1.45" fill="#ffffff"/>',
    ].join(''),
  ),

  'spec-frame-rest': buildGlassIcon(
    'spec-frame-rest',
    PALETTES.prismViolet,
    [
      '<linearGradient id="hsr-spec-frame-rest-line" x1="0.5" y1="0" x2="0.5" y2="1">',
      '<stop offset="0%" stop-color="#fde68a"/>',
      '<stop offset="100%" stop-color="#f472b6"/>',
      '</linearGradient>',
    ].join(''),
    [
      // Rest-frame anchor vertical wavelength line
      '<line x1="12.2" y1="7.4" x2="12.2" y2="24.6" stroke="url(#hsr-spec-frame-rest-line)" stroke-width="2" stroke-linecap="round"/>',
      '<circle cx="12.2" cy="9.2" r="1.75" fill="#fef08a"/>',
      // Shifted observed-frame ghost line + redshift delta arrow
      '<line x1="22.8" y1="8.8" x2="22.8" y2="23.4" stroke="#7dd3fc" stroke-opacity="0.65" stroke-width="1.4" stroke-dasharray="2.2 1.8" stroke-linecap="round"/>',
      '<path d="M14.8 16.2H20.4M18.2 13.8L20.6 16.2L18.2 18.6" fill="none" stroke="#e0f2fe" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>',
    ].join(''),
  ),

  'export-fits': buildGlassIcon(
    'export-fits',
    PALETTES.sapphire,
    [
      '<linearGradient id="hsr-export-fits-card" x1="0" y1="0" x2="1" y2="1">',
      '<stop offset="0%" stop-color="#38bdf8" stop-opacity="0.52"/>',
      '<stop offset="100%" stop-color="#1e3a8a" stop-opacity="0.65"/>',
      '</linearGradient>',
    ].join(''),
    [
      // Scientific FITS data matrix card
      '<rect x="7.4" y="6.8" width="17.2" height="12.4" rx="2.4" fill="url(#hsr-export-fits-card)" stroke="#bae6fd" stroke-width="1"/>',
      '<path d="M13.1 6.8V19.2M18.9 6.8V19.2M7.4 11H24.6M7.4 15.1H24.6" stroke="#e0f2fe" stroke-opacity="0.5" stroke-width="0.8"/>',
      // Downward export arrow
      '<path d="M16 15.6V24.4M12.6 21.4L16 24.8L19.4 21.4" fill="none" stroke="#6ee7b7" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
    ].join(''),
  ),

  'export-png': buildGlassIcon(
    'export-png',
    PALETTES.roseNebula,
    [
      '<linearGradient id="hsr-export-png-frame" x1="0" y1="0" x2="1" y2="1">',
      '<stop offset="0%" stop-color="#f472b6" stop-opacity="0.45"/>',
      '<stop offset="100%" stop-color="#38bdf8" stop-opacity="0.45"/>',
      '</linearGradient>',
    ].join(''),
    [
      // Publication PNG image preview frame
      '<rect x="7" y="6.8" width="18" height="12.6" rx="2.5" fill="url(#hsr-export-png-frame)" stroke="#fbcfe8" stroke-width="1"/>',
      '<circle cx="11.6" cy="11.1" r="1.65" fill="#fef08a"/>',
      '<path d="M8.4 18L13.2 13.4L16.4 16.1L19.8 12.2L23.6 18Z" fill="#e0f2fe" fill-opacity="0.72"/>',
      // Downward download arrow
      '<path d="M16 16.4V24.6M12.8 21.6L16 24.8L19.2 21.6" fill="none" stroke="#fde68a" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
    ].join(''),
  ),

  'map-ifu-cube': buildGlassIcon(
    'map-ifu-cube',
    PALETTES.prismViolet,
    [
      '<linearGradient id="hsr-map-ifu-cube-face" x1="0" y1="0" x2="1" y2="1">',
      '<stop offset="0%" stop-color="#38bdf8" stop-opacity="0.72"/>',
      '<stop offset="50%" stop-color="#a855f7" stop-opacity="0.55"/>',
      '<stop offset="100%" stop-color="#fbbf24" stop-opacity="0.72"/>',
      '</linearGradient>',
    ].join(''),
    [
      // Stacked spectral wavelength slices of an IFU emission cube
      '<polygon points="16,6.8 24.4,11.2 16,15.6 7.6,11.2" fill="url(#hsr-map-ifu-cube-face)" stroke="#e9d5ff" stroke-width="1.15" stroke-linejoin="round"/>',
      '<path d="M7.6 15.6L16 20L24.4 15.6" fill="none" stroke="#38bdf8" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>',
      '<path d="M7.6 20.2L16 24.6L24.4 20.2" fill="none" stroke="#fbbf24" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>',
      '<circle cx="16" cy="11.2" r="1.6" fill="#fef08a"/>',
    ].join(''),
  ),

  'map-open-fits': buildGlassIcon(
    'map-open-fits',
    PALETTES.amberGold,
    [
      '<linearGradient id="hsr-map-open-fits-folder" x1="0" y1="0" x2="1" y2="1">',
      '<stop offset="0%" stop-color="#fde68a" stop-opacity="0.78"/>',
      '<stop offset="100%" stop-color="#f97316" stop-opacity="0.52"/>',
      '</linearGradient>',
    ].join(''),
    [
      // Luminous open FITS sky-plate folder
      '<path d="M7.2 10.6C7.2 9.4 8.2 8.4 9.4 8.4H13.6L15.4 10.4H22.6C23.8 10.4 24.8 11.4 24.8 12.6V21.2C24.8 22.4 23.8 23.4 22.6 23.4H9.4C8.2 23.4 7.2 22.4 7.2 21.2Z" fill="url(#hsr-map-open-fits-folder)" stroke="#fef3c7" stroke-width="1.15" stroke-linejoin="round"/>',
      '<path d="M16 19.6V13.4M13.2 16L16 13.2L18.8 16" fill="none" stroke="#fffbeb" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"/>',
    ].join(''),
  ),
};

export const RENDER_GLASS_ICON_NAMES: readonly RenderGlassIconName[] = Object.freeze(
  Object.keys(RENDER_GLASS_ICONS) as RenderGlassIconName[],
);

let glassIconInstanceCounter = 0;

/**
 * Render a glossy prismatic-glass SVG icon for 3D Render Studio, Camera Bookmarks,
 * 2D Maps, or Spectra Controls.
 *
 * Each invocation scopes its `<defs>` IDs with a monotonic instance token so
 * mounting the same icon in multiple views (including hidden `display: none`
 * workspaces) can never collide on `url(#...)` references.
 *
 * @param name Icon identifier from `RENDER_GLASS_ICONS`.
 * @param size Square pixel size (default `16`, clamped to `>= 10`).
 * @param className Optional additional CSS class names appended to the `<svg>`.
 */
export function renderControlGlassIcon(
  name: RenderGlassIconName,
  size = 16,
  className = '',
): string {
  const baseSvg = RENDER_GLASS_ICONS[name];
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
