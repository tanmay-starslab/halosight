/**
 * HaloSight Glossy Prismatic-Glass Icon System — Pack I1
 * (Shell, Workspace Tabs, Left Activity Rail, Top Header & Lower Status Banner)
 *
 * High-gloss, multi-layered crystal SVG icons inspired by HaloSight's master
 * prismatic halo emblem: sculpted rounded-glass depth base, multi-stop luminous
 * sapphire/violet/amber/coral/emerald gradients, crisp top specular highlight
 * rim, and inner refractive glow. Designed for >= 3:1 UI contrast in both Dark
 * (#0b101b) and Light (#f5f6f8) themes.
 *
 * INVARIANT: Every <defs> gradient/clip/filter ID is globally unique per icon
 * (`hsg-<slug>-<part>`) so multiple icons mounted simultaneously never collide.
 */

export type ShellGlassIconName =
  // Workspace Tabs (4)
  | 'tab-3d'
  | 'tab-2d'
  | 'tab-spectra'
  | 'tab-studio'
  // Header & Chrome (13)
  | 'sidebar-toggle'
  | 'object-galaxy'
  | 'search-palette'
  | 'ask-ai'
  | 'settings-gear'
  | 'theme-dark'
  | 'theme-light'
  | 'sound-on'
  | 'sound-off'
  | 'shortcuts-keys'
  | 'help-compass'
  | 'star-pin'
  | 'star-filled'
  // Activity Rail (7)
  | 'rail-explore'
  | 'rail-render3d'
  | 'rail-layers'
  | 'rail-labs'
  | 'rail-favorites'
  | 'rail-shortcuts'
  | 'rail-activity'
  // Local Object Badge (1)
  | 'object-local-hdf5'
  // Status Bar (11)
  | 'status-gpu'
  | 'status-orbit'
  | 'status-grid'
  | 'status-camera-snap'
  | 'status-fits'
  | 'status-png'
  | 'status-sync'
  | 'status-macro'
  | 'status-voigt'
  | 'status-credits'
  | 'status-github'
  | 'status-csv'
  | 'status-ion-wave'
  // Primary Action & HUD Controls (4)
  | 'action-popout'
  | 'action-return'
  | 'action-beam'
  | 'action-share';

interface GlassTilePalette {
  top: string;
  mid: string;
  bot: string;
  glow: string;
  rim: string;
}

/**
 * Shared sculpted rounded-glass tile base + inner refractive caustic + top
 * specular dome sheen. Every ID is namespaced by `slug` for guaranteed DOM
 * uniqueness across the entire icon pack.
 */
function buildGlassTile(
  slug: string,
  palette: GlassTilePalette,
  foregroundDefs: string,
  foregroundLayers: string,
): string {
  const bgId = `hsg-${slug}-bg`;
  const glowId = `hsg-${slug}-glow`;
  const sheenId = `hsg-${slug}-sheen`;
  const rimId = `hsg-${slug}-rim`;

  return `<defs>
  <linearGradient id="${bgId}" x1="2" y1="1.5" x2="22" y2="22.5" gradientUnits="userSpaceOnUse">
    <stop offset="0%" stop-color="${palette.top}"/>
    <stop offset="52%" stop-color="${palette.mid}"/>
    <stop offset="100%" stop-color="${palette.bot}"/>
  </linearGradient>
  <radialGradient id="${glowId}" cx="50%" cy="62%" r="54%">
    <stop offset="0%" stop-color="${palette.glow}" stop-opacity="0.52"/>
    <stop offset="55%" stop-color="${palette.glow}" stop-opacity="0.16"/>
    <stop offset="100%" stop-color="${palette.glow}" stop-opacity="0"/>
  </radialGradient>
  <linearGradient id="${sheenId}" x1="12" y1="2" x2="12" y2="11.5" gradientUnits="userSpaceOnUse">
    <stop offset="0%" stop-color="#ffffff" stop-opacity="0.52"/>
    <stop offset="48%" stop-color="#ffffff" stop-opacity="0.14"/>
    <stop offset="100%" stop-color="#ffffff" stop-opacity="0"/>
  </linearGradient>
  <linearGradient id="${rimId}" x1="3" y1="1.5" x2="21" y2="22.5" gradientUnits="userSpaceOnUse">
    <stop offset="0%" stop-color="#ffffff" stop-opacity="0.62"/>
    <stop offset="38%" stop-color="${palette.rim}" stop-opacity="0.45"/>
    <stop offset="100%" stop-color="${palette.rim}" stop-opacity="0.18"/>
  </linearGradient>
  ${foregroundDefs}
</defs>
<rect class="hs-glass-base" x="0" y="0" width="24" height="24" rx="6.2" fill="url(#${bgId})"/>
<rect x="0" y="0" width="24" height="24" rx="6.2" fill="url(#${glowId})"/>
<path class="hs-glass-sheen" d="M6.2 0.7h11.6a5.5 5.5 0 0 1 5.4 4.4c-3.2 2.1-6.8 3.2-11.2 3.2S4 7.2 0.8 5.1A5.5 5.5 0 0 1 6.2 0.7Z" fill="url(#${sheenId})"/>
${foregroundLayers}
<rect class="hs-glass-rim" x="0.5" y="0.5" width="23" height="23" rx="5.8" stroke="url(#${rimId})" stroke-width="0.95"/>`;
}

export const SHELL_GLASS_ICONS: Readonly<Record<ShellGlassIconName, string>> = {
  // -------------------------------------------------------------------------
  // WORKSPACE TABS (4)
  // -------------------------------------------------------------------------

  /** Prismatic galactic halo + glowing golden core */
  'tab-3d': buildGlassTile(
    'tab3d',
    { top: '#1c2b59', mid: '#141c3d', bot: '#0c1026', glow: '#7c5cff', rim: '#7dd3fc' },
    `<linearGradient id="hsg-tab3d-ring" x1="4" y1="8" x2="20" y2="16" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#38bdf8"/>
      <stop offset="48%" stop-color="#a78bfa"/>
      <stop offset="100%" stop-color="#fbbf24"/>
    </linearGradient>
    <radialGradient id="hsg-tab3d-core" cx="42%" cy="38%" r="58%">
      <stop offset="0%" stop-color="#fffbeb"/>
      <stop offset="42%" stop-color="#fbbf24"/>
      <stop offset="100%" stop-color="#f97316"/>
    </radialGradient>
    <radialGradient id="hsg-tab3d-aura" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="#fbbf24" stop-opacity="0.65"/>
      <stop offset="100%" stop-color="#38bdf8" stop-opacity="0"/>
    </radialGradient>`,
    `<circle cx="12" cy="12" r="7.2" fill="url(#hsg-tab3d-aura)"/>
    <ellipse cx="12" cy="12" rx="7.6" ry="3.3" transform="rotate(-24 12 12)" stroke="url(#hsg-tab3d-ring)" stroke-width="2.1" opacity="0.95"/>
    <ellipse cx="12" cy="12" rx="5.8" ry="2.2" transform="rotate(30 12 12)" stroke="#7dd3fc" stroke-width="1.15" opacity="0.68"/>
    <circle cx="12" cy="12" r="3.4" fill="url(#hsg-tab3d-core)"/>
    <ellipse cx="11.1" cy="10.9" rx="1.1" ry="0.7" transform="rotate(-25 11.1 10.9)" fill="#ffffff" opacity="0.88"/>
    <circle cx="17.6" cy="8.4" r="1.15" fill="#e0f2fe"/>`,
  ),

  /** Multi-band cosmic projection lens */
  'tab-2d': buildGlassTile(
    'tab2d',
    { top: '#123859', mid: '#0f2544', bot: '#09152a', glow: '#2dd4bf', rim: '#67e8f9' },
    `<linearGradient id="hsg-tab2d-map" x1="5" y1="5" x2="19" y2="19" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#38bdf8"/>
      <stop offset="50%" stop-color="#2dd4bf"/>
      <stop offset="100%" stop-color="#fbbf24"/>
    </linearGradient>
    <radialGradient id="hsg-tab2d-lens" cx="38%" cy="34%" r="62%">
      <stop offset="0%" stop-color="#e0f2fe" stop-opacity="0.58"/>
      <stop offset="45%" stop-color="#38bdf8" stop-opacity="0.22"/>
      <stop offset="100%" stop-color="#0f172a" stop-opacity="0.45"/>
    </radialGradient>`,
    `<rect x="4.5" y="4.5" width="15" height="15" rx="3.5" fill="url(#hsg-tab2d-map)" opacity="0.28"/>
    <circle cx="12" cy="12" r="6.8" fill="url(#hsg-tab2d-lens)" stroke="url(#hsg-tab2d-map)" stroke-width="1.6"/>
    <path d="M7.4 13.8c1.4-2.4 2.9-3.6 4.6-3.6s3.2 1.2 4.6 3.6c-1.4 1.6-2.9 2.4-4.6 2.4s-3.2-.8-4.6-2.4Z" fill="url(#hsg-tab2d-map)" opacity="0.85"/>
    <circle cx="12" cy="12" r="2.2" fill="#fef3c7"/>
    <path d="M12 5.2v2.1M12 16.7v2.1M5.2 12h2.1M16.7 12h2.1" stroke="#e0f2fe" stroke-width="1.15" stroke-linecap="round" opacity="0.82"/>`,
  ),

  /** Crystal dispersion prism splitting rainbow spectral beam */
  'tab-spectra': buildGlassTile(
    'tabspec',
    { top: '#231f54', mid: '#171738', bot: '#0c0d22', glow: '#f472b6', rim: '#c4b5fd' },
    `<linearGradient id="hsg-tabspec-prism" x1="8" y1="6" x2="15" y2="18" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#e0f2fe" stop-opacity="0.94"/>
      <stop offset="50%" stop-color="#93c5fd" stop-opacity="0.72"/>
      <stop offset="100%" stop-color="#c084fc" stop-opacity="0.88"/>
    </linearGradient>`,
    `<path d="M3.8 13.5 9.2 11.7" stroke="#f8fafc" stroke-width="1.7" stroke-linecap="round"/>
    <path d="M13.8 11.4 20.2 8.2v2.2l-6.1 2.1Z" fill="#fb7185" opacity="0.92"/>
    <path d="M14.1 12.4 20.2 10.6v2.1l-6.1 1Z" fill="#fbbf24" opacity="0.94"/>
    <path d="M14.1 13.5 20.2 13v2.1l-6.1-.4Z" fill="#34d399" opacity="0.92"/>
    <path d="M13.8 14.5 20.2 15.4v2.1l-6.5-1.8Z" fill="#38bdf8" opacity="0.94"/>
    <polygon points="11.4,5.4 16.4,17.2 6.4,17.2" fill="url(#hsg-tabspec-prism)" stroke="#ffffff" stroke-opacity="0.75" stroke-width="0.9" stroke-linejoin="round"/>
    <polygon points="11.4,5.4 13.6,17.2 11.4,17.2" fill="#ffffff" opacity="0.32"/>`,
  ),

  /** Observatory dome + luminous orbital ring */
  'tab-studio': buildGlassTile(
    'tabstud',
    { top: '#2b2254', mid: '#1b1a3d', bot: '#0f1028', glow: '#f59e0b', rim: '#fcd34d' },
    `<linearGradient id="hsg-tabstud-dome" x1="7" y1="7" x2="17" y2="18" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#e0e7ff"/>
      <stop offset="48%" stop-color="#818cf8"/>
      <stop offset="100%" stop-color="#4338ca"/>
    </linearGradient>
    <linearGradient id="hsg-tabstud-ring" x1="4" y1="14" x2="20" y2="9" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#fbbf24"/>
      <stop offset="55%" stop-color="#fb7185"/>
      <stop offset="100%" stop-color="#38bdf8"/>
    </linearGradient>`,
    `<path d="M6.2 16.5a5.8 5.8 0 0 1 11.6 0v1.6H6.2v-1.6Z" fill="url(#hsg-tabstud-dome)"/>
    <path d="M11.1 10.9h1.8v6.2h-1.8Z" fill="#1e1b4b" opacity="0.78"/>
    <rect x="4.8" y="16.8" width="14.4" height="2.4" rx="1.2" fill="#c7d2fe"/>
    <path d="M4.2 13.8c2.8-2.8 11.6-6.2 15.6-4.5" stroke="url(#hsg-tabstud-ring)" stroke-width="1.85" stroke-linecap="round"/>
    <circle cx="17.8" cy="7.1" r="1.45" fill="#fde68a"/>
    <circle cx="7.4" cy="7.6" r="0.85" fill="#7dd3fc"/>`,
  ),

  // -------------------------------------------------------------------------
  // HEADER & CHROME (13)
  // -------------------------------------------------------------------------

  /** Sculpted glass panel with luminous sapphire sidebar rail */
  'sidebar-toggle': buildGlassTile(
    'sidebar',
    { top: '#1a2e52', mid: '#13203b', bot: '#0b1326', glow: '#38bdf8', rim: '#7dd3fc' },
    `<linearGradient id="hsg-sidebar-pane" x1="5" y1="5" x2="11" y2="19" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#7dd3fc"/>
      <stop offset="100%" stop-color="#2563eb"/>
    </linearGradient>
    <linearGradient id="hsg-sidebar-frame" x1="5" y1="5" x2="19" y2="19" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#e0f2fe" stop-opacity="0.34"/>
      <stop offset="100%" stop-color="#38bdf8" stop-opacity="0.12"/>
    </linearGradient>`,
    `<rect x="4.5" y="5.2" width="15" height="13.6" rx="2.6" fill="url(#hsg-sidebar-frame)" stroke="#bae6fd" stroke-opacity="0.65" stroke-width="1.1"/>
    <rect x="5.4" y="6.1" width="4.8" height="11.8" rx="1.6" fill="url(#hsg-sidebar-pane)"/>
    <rect x="6.5" y="8" width="2.6" height="1.2" rx="0.6" fill="#ffffff" opacity="0.88"/>
    <rect x="6.5" y="10.4" width="2.6" height="1.2" rx="0.6" fill="#e0f2fe" opacity="0.72"/>
    <rect x="6.5" y="12.8" width="2.0" height="1.2" rx="0.6" fill="#e0f2fe" opacity="0.6"/>
    <path d="M13.2 9.4 16 12l-2.8 2.6" stroke="#fde68a" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"/>`,
  ),

  /** Luminous barred spiral galaxy medallion */
  'object-galaxy': buildGlassTile(
    'objgal',
    { top: '#24235e', mid: '#16173d', bot: '#0b0c24', glow: '#a78bfa', rim: '#c4b5fd' },
    `<linearGradient id="hsg-objgal-arm" x1="4" y1="6" x2="20" y2="18" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#38bdf8"/>
      <stop offset="50%" stop-color="#c084fc"/>
      <stop offset="100%" stop-color="#fbbf24"/>
    </linearGradient>
    <radialGradient id="hsg-objgal-nuc" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="#ffffff"/>
      <stop offset="52%" stop-color="#fde68a"/>
      <stop offset="100%" stop-color="#f59e0b" stop-opacity="0"/>
    </radialGradient>`,
    `<path d="M6.4 15.2c-.8-3.8 2.2-7.8 6.4-8.2 2.4-.2 4.4.8 5.2 2.3" stroke="url(#hsg-objgal-arm)" stroke-width="2" stroke-linecap="round"/>
    <path d="M17.6 8.8c.8 3.8-2.2 7.8-6.4 8.2-2.4.2-4.4-.8-5.2-2.3" stroke="url(#hsg-objgal-arm)" stroke-width="2" stroke-linecap="round" opacity="0.88"/>
    <circle cx="12" cy="12" r="4.2" fill="url(#hsg-objgal-nuc)"/>
    <circle cx="12" cy="12" r="1.7" fill="#fffbeb"/>
    <circle cx="7.1" cy="7.8" r="0.9" fill="#bae6fd"/>
    <circle cx="17.1" cy="16.2" r="0.9" fill="#fde68a"/>`,
  ),

  /** Faceted crystal magnifying lens */
  'search-palette': buildGlassTile(
    'search',
    { top: '#173459', mid: '#112340', bot: '#0a1428', glow: '#38bdf8', rim: '#7dd3fc' },
    `<radialGradient id="hsg-search-glass" cx="38%" cy="35%" r="65%">
      <stop offset="0%" stop-color="#ffffff" stop-opacity="0.72"/>
      <stop offset="46%" stop-color="#7dd3fc" stop-opacity="0.32"/>
      <stop offset="100%" stop-color="#1d4ed8" stop-opacity="0.45"/>
    </radialGradient>
    <linearGradient id="hsg-search-handle" x1="14" y1="14" x2="19.5" y2="19.5" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#fbbf24"/>
      <stop offset="100%" stop-color="#f97316"/>
    </linearGradient>`,
    `<path d="M14.7 14.7 19 19" stroke="url(#hsg-search-handle)" stroke-width="2.6" stroke-linecap="round"/>
    <circle cx="10.7" cy="10.7" r="5.1" fill="url(#hsg-search-glass)" stroke="#bae6fd" stroke-width="1.65"/>
    <path d="M8.1 8.8a3.2 3.2 0 0 1 3.7-1.1" stroke="#ffffff" stroke-width="1.2" stroke-linecap="round" opacity="0.86"/>`,
  ),

  /** Luminous prismatic spark orb */
  'ask-ai': buildGlassTile(
    'askai',
    { top: '#31206b', mid: '#1e174a', bot: '#110d2e', glow: '#f472b6', rim: '#e879f9' },
    `<radialGradient id="hsg-askai-orb" cx="42%" cy="38%" r="58%">
      <stop offset="0%" stop-color="#fffbeb"/>
      <stop offset="35%" stop-color="#f472b6"/>
      <stop offset="72%" stop-color="#8b5cf6"/>
      <stop offset="100%" stop-color="#38bdf8" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="hsg-askai-star" x1="6" y1="5" x2="17" y2="18" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#ffffff"/>
      <stop offset="48%" stop-color="#fde68a"/>
      <stop offset="100%" stop-color="#f472b6"/>
    </linearGradient>`,
    `<circle cx="11.5" cy="12.2" r="6.8" fill="url(#hsg-askai-orb)" opacity="0.58"/>
    <path d="M11.2 4.8 13 9.7l4.9 1.8-4.9 1.8-1.8 4.9-1.8-4.9-4.9-1.8 4.9-1.8 1.8-4.9Z" fill="url(#hsg-askai-star)"/>
    <path d="M17.4 5.2 18.1 7l1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7.7-1.8Z" fill="#7dd3fc"/>`,
  ),

  /** Chamfered sapphire-silver gear with glowing amber jewel core */
  'settings-gear': buildGlassTile(
    'settings',
    { top: '#1e2c4d', mid: '#141e36', bot: '#0c1222', glow: '#60a5fa', rim: '#93c5fd' },
    `<linearGradient id="hsg-settings-gear" x1="5" y1="5" x2="19" y2="19" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#f1f5f9"/>
      <stop offset="50%" stop-color="#93c5fd"/>
      <stop offset="100%" stop-color="#3b82f6"/>
    </linearGradient>
    <radialGradient id="hsg-settings-core" cx="42%" cy="38%" r="58%">
      <stop offset="0%" stop-color="#fffbeb"/>
      <stop offset="52%" stop-color="#fbbf24"/>
      <stop offset="100%" stop-color="#d97706"/>
    </radialGradient>`,
    `<path d="M10.8 4.6h2.4l.5 1.8a5.7 5.7 0 0 1 1.4.6l1.6-1 1.7 1.7-1 1.6c.25.44.45.91.6 1.4l1.8.5v2.4l-1.8.5a5.7 5.7 0 0 1-.6 1.4l1 1.6-1.7 1.7-1.6-1a5.7 5.7 0 0 1-1.4.6l-.5 1.8h-2.4l-.5-1.8a5.7 5.7 0 0 1-1.4-.6l-1.6 1-1.7-1.7 1-1.6a5.7 5.7 0 0 1-.6-1.4l-1.8-.5v-2.4l1.8-.5a5.7 5.7 0 0 1 .6-1.4l-1-1.6 1.7-1.7 1.6 1a5.7 5.7 0 0 1 1.4-.6l.5-1.8Z" fill="url(#hsg-settings-gear)"/>
    <circle cx="12" cy="12" r="3.4" fill="#0f172a"/>
    <circle cx="12" cy="12" r="2.3" fill="url(#hsg-settings-core)"/>`,
  ),

  /** Deep indigo-violet crescent moon with luminous stars */
  'theme-dark': buildGlassTile(
    'themedark',
    { top: '#1d1f52', mid: '#131538', bot: '#090b21', glow: '#818cf8', rim: '#a5b4fc' },
    `<linearGradient id="hsg-themedark-moon" x1="6" y1="5" x2="18" y2="19" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#f8fafc"/>
      <stop offset="48%" stop-color="#a5b4fc"/>
      <stop offset="100%" stop-color="#6366f1"/>
    </linearGradient>`,
    `<path d="M16.8 14.5A6.2 6.2 0 0 1 9.5 7.2a6.2 6.2 0 1 0 7.3 7.3Z" fill="url(#hsg-themedark-moon)"/>
    <circle cx="15.8" cy="7.4" r="1.25" fill="#fde68a"/>
    <circle cx="17.8" cy="10.4" r="0.8" fill="#7dd3fc"/>`,
  ),

  /** Radiant liquid-amber sun orb with faceted rays */
  'theme-light': buildGlassTile(
    'themelight',
    { top: '#432717', mid: '#2b1812', bot: '#1a0e0c', glow: '#f59e0b', rim: '#fde68a' },
    `<radialGradient id="hsg-themelight-sun" cx="42%" cy="38%" r="58%">
      <stop offset="0%" stop-color="#fffbeb"/>
      <stop offset="45%" stop-color="#fbbf24"/>
      <stop offset="100%" stop-color="#ea580c"/>
    </radialGradient>
    <linearGradient id="hsg-themelight-ray" x1="5" y1="5" x2="19" y2="19" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#fef3c7"/>
      <stop offset="100%" stop-color="#f59e0b"/>
    </linearGradient>`,
    `<path d="M12 4.3v2M12 17.7v2M4.3 12h2M17.7 12h2M6.5 6.5l1.4 1.4M16.1 16.1l1.4 1.4M17.5 6.5l-1.4 1.4M7.9 16.1l-1.4 1.4" stroke="url(#hsg-themelight-ray)" stroke-width="1.8" stroke-linecap="round"/>
    <circle cx="12" cy="12" r="4.1" fill="url(#hsg-themelight-sun)"/>
    <ellipse cx="11" cy="10.7" rx="1.25" ry="0.8" transform="rotate(-24 11 10.7)" fill="#ffffff" opacity="0.85"/>`,
  ),

  /** Sculpted crystal speaker cone with luminous cyan-emerald wave arcs */
  'sound-on': buildGlassTile(
    'soundon',
    { top: '#113a4a', mid: '#0d2636', bot: '#081622', glow: '#2dd4bf', rim: '#5eead4' },
    `<linearGradient id="hsg-soundon-cone" x1="5" y1="7" x2="13" y2="17" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#e0f2fe"/>
      <stop offset="55%" stop-color="#38bdf8"/>
      <stop offset="100%" stop-color="#0284c7"/>
    </linearGradient>`,
    `<path d="M5.2 9.6h2.8l3.8-3.2v11.2L8 14.4H5.2a1 1 0 0 1-1-1v-2.8a1 1 0 0 1 1-1Z" fill="url(#hsg-soundon-cone)"/>
    <path d="M14.4 9.1a4 4 0 0 1 0 5.8" stroke="#5eead4" stroke-width="1.75" stroke-linecap="round"/>
    <path d="M16.9 6.9a7 7 0 0 1 0 10.2" stroke="#38bdf8" stroke-width="1.65" stroke-linecap="round" opacity="0.86"/>`,
  ),

  /** Muted slate-sapphire speaker cone with crisp coral-amber slash */
  'sound-off': buildGlassTile(
    'soundoff',
    { top: '#2c1f38', mid: '#1e1629', bot: '#120d1a', glow: '#fb7185', rim: '#fda4af' },
    `<linearGradient id="hsg-soundoff-cone" x1="5" y1="7" x2="13" y2="17" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#cbd5e1"/>
      <stop offset="100%" stop-color="#64748b"/>
    </linearGradient>
    <linearGradient id="hsg-soundoff-x" x1="14" y1="9" x2="19" y2="15" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#fda4af"/>
      <stop offset="100%" stop-color="#f43f5e"/>
    </linearGradient>`,
    `<path d="M5.2 9.6h2.8l3.8-3.2v11.2L8 14.4H5.2a1 1 0 0 1-1-1v-2.8a1 1 0 0 1 1-1Z" fill="url(#hsg-soundoff-cone)"/>
    <path d="M14.6 9.4 19 14.6M19 9.4l-4.4 5.2" stroke="url(#hsg-soundoff-x)" stroke-width="2" stroke-linecap="round"/>`,
  ),

  /** Glossy glass command keycap */
  'shortcuts-keys': buildGlassTile(
    'keys',
    { top: '#242952', mid: '#171b38', bot: '#0d1024', glow: '#818cf8', rim: '#a5b4fc' },
    `<linearGradient id="hsg-keys-cap" x1="6" y1="6" x2="18" y2="18" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#e0e7ff"/>
      <stop offset="55%" stop-color="#818cf8"/>
      <stop offset="100%" stop-color="#4f46e5"/>
    </linearGradient>`,
    `<rect x="5" y="5.5" width="14" height="13" rx="3" fill="url(#hsg-keys-cap)" opacity="0.25" stroke="#c7d2fe" stroke-opacity="0.7" stroke-width="1.05"/>
    <path d="M9.5 10.2a1.7 1.7 0 1 1 1.7-1.7v7a1.7 1.7 0 1 1-1.7-1.7h5a1.7 1.7 0 1 1-1.7 1.7v-7a1.7 1.7 0 1 1 1.7 1.7h-5Z" stroke="#f8fafc" stroke-width="1.55" stroke-linejoin="round"/>`,
  ),

  /** Prismatic observatory compass rose */
  'help-compass': buildGlassTile(
    'compass',
    { top: '#183354', mid: '#11223b', bot: '#0a1426', glow: '#38bdf8', rim: '#7dd3fc' },
    `<linearGradient id="hsg-compass-north" x1="12" y1="6" x2="16" y2="12" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#fb7185"/>
      <stop offset="100%" stop-color="#f59e0b"/>
    </linearGradient>
    <linearGradient id="hsg-compass-south" x1="8" y1="12" x2="12" y2="18" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#e0f2fe"/>
      <stop offset="100%" stop-color="#38bdf8"/>
    </linearGradient>`,
    `<circle cx="12" cy="12" r="6.8" stroke="#93c5fd" stroke-opacity="0.7" stroke-width="1.35" fill="#0f172a" fill-opacity="0.35"/>
    <polygon points="15.8,8.2 13.4,13.4 10.6,10.6" fill="url(#hsg-compass-north)"/>
    <polygon points="8.2,15.8 10.6,10.6 13.4,13.4" fill="url(#hsg-compass-south)"/>
    <circle cx="12" cy="12" r="1.35" fill="#ffffff"/>`,
  ),

  /** Translucent beveled crystal star outline */
  'star-pin': buildGlassTile(
    'starpin',
    { top: '#1d2b4f', mid: '#141e38', bot: '#0b1224', glow: '#93c5fd', rim: '#bfdbfe' },
    `<linearGradient id="hsg-starpin-edge" x1="6" y1="5" x2="18" y2="19" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#fef3c7"/>
      <stop offset="52%" stop-color="#93c5fd"/>
      <stop offset="100%" stop-color="#60a5fa"/>
    </linearGradient>`,
    `<path d="M12 5.2 14 9.3l4.5.6-3.3 3.2.8 4.5L12 15.5 8 17.6l.8-4.5-3.3-3.2 4.5-.6L12 5.2Z" fill="#93c5fd" fill-opacity="0.18" stroke="url(#hsg-starpin-edge)" stroke-width="1.65" stroke-linejoin="round"/>`,
  ),

  /** Radiant faceted golden-amber star jewel */
  'star-filled': buildGlassTile(
    'starfill',
    { top: '#422a14', mid: '#2c1b0e', bot: '#190f08', glow: '#fbbf24', rim: '#fde68a' },
    `<linearGradient id="hsg-starfill-body" x1="7" y1="5" x2="17" y2="19" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#fffbeb"/>
      <stop offset="40%" stop-color="#fbbf24"/>
      <stop offset="100%" stop-color="#ea580c"/>
    </linearGradient>`,
    `<path d="M12 4.9 14.2 9.3l4.8.7-3.5 3.4.8 4.8L12 15.9 7.7 18.2l.8-4.8L5 10l4.8-.7L12 4.9Z" fill="url(#hsg-starfill-body)" stroke="#fef3c7" stroke-opacity="0.75" stroke-width="0.8" stroke-linejoin="round"/>
    <path d="M12 5.8 13.6 9.6 12 11.4 10.4 9.6 12 5.8Z" fill="#ffffff" opacity="0.52"/>`,
  ),

  // -------------------------------------------------------------------------
  // ACTIVITY RAIL (6)
  // -------------------------------------------------------------------------

  /** Cosmic astrolabe / telescope lens revealing golden starfield */
  'rail-explore': buildGlassTile(
    'rexplore',
    { top: '#173659', mid: '#102440', bot: '#091426', glow: '#38bdf8', rim: '#7dd3fc' },
    `<linearGradient id="hsg-rexplore-ring" x1="5" y1="5" x2="19" y2="19" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#7dd3fc"/>
      <stop offset="50%" stop-color="#a78bfa"/>
      <stop offset="100%" stop-color="#fbbf24"/>
    </linearGradient>`,
    `<circle cx="12" cy="12" r="6.6" stroke="url(#hsg-rexplore-ring)" stroke-width="1.65" fill="#0c1930" fill-opacity="0.5"/>
    <ellipse cx="12" cy="12" rx="6.5" ry="2.7" transform="rotate(-22 12 12)" stroke="#bae6fd" stroke-width="1.15" opacity="0.72"/>
    <circle cx="12" cy="12" r="2.1" fill="#fde68a"/>
    <circle cx="9.1" cy="9.2" r="0.95" fill="#7dd3fc"/>
    <circle cx="15.3" cy="14.5" r="0.85" fill="#f472b6"/>`,
  ),

  /** Isometric refractive crystal cube */
  'rail-render3d': buildGlassTile(
    'r3d',
    { top: '#23235c', mid: '#15183f', bot: '#0c0d26', glow: '#8b5cf6', rim: '#a5b4fc' },
    `<linearGradient id="hsg-r3d-top" x1="6" y1="5" x2="18" y2="11" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#e0f2fe"/>
      <stop offset="100%" stop-color="#38bdf8"/>
    </linearGradient>
    <linearGradient id="hsg-r3d-left" x1="5" y1="9" x2="12" y2="19" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#818cf8"/>
      <stop offset="100%" stop-color="#4f46e5"/>
    </linearGradient>
    <linearGradient id="hsg-r3d-right" x1="12" y1="9" x2="19" y2="19" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#38bdf8"/>
      <stop offset="100%" stop-color="#0284c7"/>
    </linearGradient>`,
    `<polygon points="12,5.1 18.2,8.6 12,12.1 5.8,8.6" fill="url(#hsg-r3d-top)"/>
    <polygon points="5.8,8.6 12,12.1 12,18.9 5.8,15.4" fill="url(#hsg-r3d-left)"/>
    <polygon points="18.2,8.6 12,12.1 12,18.9 18.2,15.4" fill="url(#hsg-r3d-right)"/>
    <circle cx="12" cy="12.1" r="1.45" fill="#fde68a"/>`,
  ),

  /** Stacked translucent prismatic glass planes */
  'rail-layers': buildGlassTile(
    'rlayers',
    { top: '#123852', mid: '#0d2438', bot: '#081524', glow: '#34d399', rim: '#6ee7b7' },
    `<linearGradient id="hsg-rlayers-1" x1="5" y1="5" x2="19" y2="11" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#e0f2fe"/>
      <stop offset="100%" stop-color="#38bdf8"/>
    </linearGradient>
    <linearGradient id="hsg-rlayers-2" x1="5" y1="10" x2="19" y2="15" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#6ee7b7"/>
      <stop offset="100%" stop-color="#10b981"/>
    </linearGradient>
    <linearGradient id="hsg-rlayers-3" x1="5" y1="14" x2="19" y2="19" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#fde68a"/>
      <stop offset="100%" stop-color="#f59e0b"/>
    </linearGradient>`,
    `<polygon points="12,13.6 18.4,16.4 12,19.1 5.6,16.4" fill="url(#hsg-rlayers-3)" opacity="0.9"/>
    <polygon points="12,9.7 18.4,12.5 12,15.2 5.6,12.5" fill="url(#hsg-rlayers-2)" opacity="0.92"/>
    <polygon points="12,5.6 18.4,8.4 12,11.1 5.6,8.4" fill="url(#hsg-rlayers-1)"/>`,
  ),

  /** Glowing crystal laboratory flask / prism alembic */
  'rail-labs': buildGlassTile(
    'rlabs',
    { top: '#133a47', mid: '#0e2633', bot: '#081620', glow: '#34d399', rim: '#6ee7b7' },
    `<linearGradient id="hsg-rlabs-fluid" x1="7" y1="12" x2="17" y2="18.5" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#34d399"/>
      <stop offset="55%" stop-color="#22d3ee"/>
      <stop offset="100%" stop-color="#3b82f6"/>
    </linearGradient>`,
    `<path d="M9.6 5.4h4.8M10.4 5.4v3.9l-4.2 6.8a1.7 1.7 0 0 0 1.45 2.6h8.7a1.7 1.7 0 0 0 1.45-2.6l-4.2-6.8V5.4" fill="#e0f2fe" fill-opacity="0.16" stroke="#bae6fd" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"/>
    <path d="M8.3 13.4h7.4l1.5 2.5a1.1 1.1 0 0 1-.95 1.7h-8.5a1.1 1.1 0 0 1-.95-1.7l1.5-2.5Z" fill="url(#hsg-rlabs-fluid)"/>
    <circle cx="11.2" cy="15.1" r="0.95" fill="#fef3c7"/>
    <circle cx="13.6" cy="11.4" r="0.85" fill="#6ee7b7"/>`,
  ),

  /** Jewel-faceted bookmark ribbon with golden star */
  'rail-favorites': buildGlassTile(
    'rfav',
    { top: '#3c214a', mid: '#261533', bot: '#150c1f', glow: '#f59e0b', rim: '#f9a8d4' },
    `<linearGradient id="hsg-rfav-ribbon" x1="7" y1="5" x2="17" y2="19" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#f472b6"/>
      <stop offset="52%" stop-color="#a855f7"/>
      <stop offset="100%" stop-color="#6366f1"/>
    </linearGradient>`,
    `<path d="M7.2 5.4h9.6a1.2 1.2 0 0 1 1.2 1.2v12.1l-6-3.3-6 3.3V6.6a1.2 1.2 0 0 1 1.2-1.2Z" fill="url(#hsg-rfav-ribbon)" stroke="#fbcfe8" stroke-opacity="0.6" stroke-width="0.85"/>
    <path d="M12 7.5 13 9.7l2.4.3-1.7 1.7.4 2.3-2.1-1.1-2.1 1.1.4-2.3-1.7-1.7 2.4-.3L12 7.5Z" fill="#fde68a"/>`,
  ),

  /** Luminous emerald-cyan telemetry pulse wave */
  'rail-activity': buildGlassTile(
    'ract',
    { top: '#0f383d', mid: '#0b252b', bot: '#06151a', glow: '#34d399', rim: '#6ee7b7' },
    `<linearGradient id="hsg-ract-wave" x1="4" y1="12" x2="20" y2="12" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#38bdf8"/>
      <stop offset="48%" stop-color="#34d399"/>
      <stop offset="100%" stop-color="#fde68a"/>
    </linearGradient>`,
    `<path d="M4.5 12.6h3.2l2-4.6 2.8 8.2 2.2-5.4 1.6 1.8h3.2" stroke="url(#hsg-ract-wave)" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/>
    <circle cx="19.2" cy="12.6" r="1.45" fill="#fef3c7"/>`,
  ),

  // -------------------------------------------------------------------------
  // STATUS BAR (9)
  // -------------------------------------------------------------------------

  /** Glossy crystalline compute processor chip */
  'status-gpu': buildGlassTile(
    'sgpu',
    { top: '#14364a', mid: '#0f2336', bot: '#081320', glow: '#34d399', rim: '#67e8f9' },
    `<linearGradient id="hsg-sgpu-die" x1="8" y1="8" x2="16" y2="16" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#6ee7b7"/>
      <stop offset="50%" stop-color="#38bdf8"/>
      <stop offset="100%" stop-color="#818cf8"/>
    </linearGradient>`,
    `<path d="M9.2 4.6v2.2M12 4.6v2.2M14.8 4.6v2.2M9.2 17.2v2.2M12 17.2v2.2M14.8 17.2v2.2M4.6 9.2h2.2M4.6 12h2.2M4.6 14.8h2.2M17.2 9.2h2.2M17.2 12h2.2M17.2 14.8h2.2" stroke="#93c5fd" stroke-width="1.35" stroke-linecap="round"/>
    <rect x="7" y="7" width="10" height="10" rx="2.2" fill="#0f172a" stroke="#7dd3fc" stroke-width="1.2"/>
    <rect x="9.1" y="9.1" width="5.8" height="5.8" rx="1.2" fill="url(#hsg-sgpu-die)"/>`,
  ),

  /** Dual-ring luminous orbital gyroscope */
  'status-orbit': buildGlassTile(
    'sorbit',
    { top: '#1c2b56', mid: '#131d3d', bot: '#0a1026', glow: '#38bdf8', rim: '#7dd3fc' },
    `<linearGradient id="hsg-sorbit-ring" x1="5" y1="6" x2="19" y2="18" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#38bdf8"/>
      <stop offset="100%" stop-color="#fbbf24"/>
    </linearGradient>`,
    `<ellipse cx="12" cy="12" rx="7.2" ry="3.2" transform="rotate(-28 12 12)" stroke="url(#hsg-sorbit-ring)" stroke-width="1.7"/>
    <ellipse cx="12" cy="12" rx="7.2" ry="3.2" transform="rotate(34 12 12)" stroke="#a78bfa" stroke-width="1.35" opacity="0.82"/>
    <circle cx="12" cy="12" r="2.4" fill="#fef3c7"/>
    <circle cx="17.8" cy="8.9" r="1.15" fill="#7dd3fc"/>`,
  ),

  /** Perspective celestial coordinate mesh */
  'status-grid': buildGlassTile(
    'sgrid',
    { top: '#143352', mid: '#0e2238', bot: '#081322', glow: '#38bdf8', rim: '#7dd3fc' },
    `<linearGradient id="hsg-sgrid-line" x1="5" y1="6" x2="19" y2="18" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#7dd3fc"/>
      <stop offset="100%" stop-color="#34d399"/>
    </linearGradient>`,
    `<rect x="5" y="5" width="14" height="14" rx="2.4" stroke="url(#hsg-sgrid-line)" stroke-width="1.3" fill="#0c1b30" fill-opacity="0.45"/>
    <path d="M9.7 5v14M14.3 5v14M5 9.7h14M5 14.3h14" stroke="#7dd3fc" stroke-opacity="0.65" stroke-width="1.05"/>
    <circle cx="12" cy="12" r="1.8" fill="#fbbf24"/>`,
  ),

  /** Precision optical camera lens housing */
  'status-camera-snap': buildGlassTile(
    'scam',
    { top: '#242352', mid: '#171738', bot: '#0d0d22', glow: '#c084fc', rim: '#d8b4fe' },
    `<radialGradient id="hsg-scam-lens" cx="40%" cy="38%" r="60%">
      <stop offset="0%" stop-color="#e0f2fe"/>
      <stop offset="45%" stop-color="#38bdf8"/>
      <stop offset="100%" stop-color="#4338ca"/>
    </radialGradient>`,
    `<path d="M5.6 8.5h2.2l1.2-1.8h6l1.2 1.8h2.2a1.6 1.6 0 0 1 1.6 1.6v6.5a1.6 1.6 0 0 1-1.6 1.6H5.6A1.6 1.6 0 0 1 4 16.6v-6.5a1.6 1.6 0 0 1 1.6-1.6Z" fill="#cbd5e1" fill-opacity="0.22" stroke="#e2e8f0" stroke-opacity="0.72" stroke-width="1.15"/>
    <circle cx="12" cy="13.1" r="3.4" fill="url(#hsg-scam-lens)" stroke="#ffffff" stroke-opacity="0.7" stroke-width="0.9"/>
    <circle cx="16.9" cy="10.4" r="0.95" fill="#fbbf24"/>`,
  ),

  /** Stacked astronomical FITS data cube plate */
  'status-fits': buildGlassTile(
    'sfits',
    { top: '#143952', mid: '#0f253b', bot: '#091524', glow: '#22d3ee', rim: '#67e8f9' },
    `<linearGradient id="hsg-sfits-band" x1="6" y1="14" x2="18" y2="14" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#38bdf8"/>
      <stop offset="50%" stop-color="#34d399"/>
      <stop offset="100%" stop-color="#fbbf24"/>
    </linearGradient>`,
    `<rect x="5.2" y="5.4" width="13.6" height="13.2" rx="2.6" fill="#0f172a" fill-opacity="0.52" stroke="#7dd3fc" stroke-width="1.25"/>
    <rect x="7.2" y="7.5" width="9.6" height="4.8" rx="1.2" fill="#38bdf8" fill-opacity="0.28"/>
    <circle cx="10.2" cy="9.9" r="1.45" fill="#fde68a"/>
    <circle cx="14.2" cy="9.7" r="0.9" fill="#6ee7b7"/>
    <rect x="7.2" y="14.1" width="9.6" height="2.4" rx="1.2" fill="url(#hsg-sfits-band)"/>`,
  ),

  /** Glossy framed cosmic image card */
  'status-png': buildGlassTile(
    'spng',
    { top: '#282357', mid: '#19173b', bot: '#0f0e24', glow: '#f472b6', rim: '#f9a8d4' },
    `<linearGradient id="hsg-spng-ridge" x1="6" y1="12" x2="18" y2="18" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#38bdf8"/>
      <stop offset="55%" stop-color="#a855f7"/>
      <stop offset="100%" stop-color="#f472b6"/>
    </linearGradient>`,
    `<rect x="4.8" y="5.6" width="14.4" height="12.8" rx="2.5" fill="#0f172a" fill-opacity="0.48" stroke="#e9d5ff" stroke-opacity="0.72" stroke-width="1.2"/>
    <path d="M6.2 16.8 10 11.8l2.6 2.8 2.2-2.2 3 4.4H6.2Z" fill="url(#hsg-spng-ridge)"/>
    <circle cx="9.2" cy="9.2" r="1.55" fill="#fde68a"/>`,
  ),

  /** Twin opposing luminous emerald-cyan sync arrows */
  'status-sync': buildGlassTile(
    'ssync',
    { top: '#103c3d', mid: '#0b262a', bot: '#07161a', glow: '#2dd4bf', rim: '#5eead4' },
    `<linearGradient id="hsg-ssync-arc" x1="6" y1="6" x2="18" y2="18" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#6ee7b7"/>
      <stop offset="100%" stop-color="#38bdf8"/>
    </linearGradient>`,
    `<path d="M17.3 9.2A5.8 5.8 0 0 0 7.1 8.5" stroke="url(#hsg-ssync-arc)" stroke-width="1.85" stroke-linecap="round"/>
    <path d="M17.6 6.2v3.3h-3.3" stroke="#6ee7b7" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"/>
    <path d="M6.7 14.8a5.8 5.8 0 0 0 10.2.7" stroke="url(#hsg-ssync-arc)" stroke-width="1.85" stroke-linecap="round"/>
    <path d="M6.4 17.8v-3.3h3.3" stroke="#38bdf8" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"/>
    <circle cx="12" cy="12" r="1.5" fill="#fef3c7"/>`,
  ),

  /** Glossy crimson-coral & amber cinema record prism orb */
  'status-macro': buildGlassTile(
    'smacro',
    { top: '#471b2d', mid: '#2e1220', bot: '#1b0a14', glow: '#fb7185', rim: '#fda4af' },
    `<radialGradient id="hsg-smacro-rec" cx="42%" cy="38%" r="58%">
      <stop offset="0%" stop-color="#fff1f2"/>
      <stop offset="40%" stop-color="#fb7185"/>
      <stop offset="100%" stop-color="#e11d48"/>
    </radialGradient>`,
    `<circle cx="12" cy="12" r="6.4" stroke="#fda4af" stroke-opacity="0.72" stroke-width="1.35" stroke-dasharray="6.2 3.2"/>
    <circle cx="12" cy="12" r="3.9" fill="url(#hsg-smacro-rec)"/>
    <ellipse cx="10.9" cy="10.6" rx="1.15" ry="0.7" transform="rotate(-24 10.9 10.6)" fill="#ffffff" opacity="0.82"/>`,
  ),

  /** Luminous spectral absorption Voigt profile trough */
  'status-voigt': buildGlassTile(
    'svoigt',
    { top: '#1d2b57', mid: '#131d3d', bot: '#0b1024', glow: '#fbbf24', rim: '#93c5fd' },
    `<linearGradient id="hsg-svoigt-curve" x1="4.5" y1="8" x2="19.5" y2="17" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#38bdf8"/>
      <stop offset="50%" stop-color="#fbbf24"/>
      <stop offset="100%" stop-color="#f472b6"/>
    </linearGradient>`,
    `<path d="M4.8 8.4h14.4" stroke="#93c5fd" stroke-opacity="0.45" stroke-width="1.1" stroke-dasharray="2 2"/>
    <path d="M4.8 8.4c2.8 0 4 .5 5 2.4l2.2 6.8 2.2-6.8c1-1.9 2.2-2.4 5-2.4" stroke="url(#hsg-svoigt-curve)" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/>
    <circle cx="12" cy="17.2" r="1.45" fill="#fef3c7"/>`,
  ),

  /** Prismatic quick-launch lightning bookmark for pinned lab shortcuts */
  'rail-shortcuts': buildGlassTile(
    'rshort',
    { top: '#3c2564', mid: '#231645', bot: '#120b28', glow: '#f59e0b', rim: '#fde68a' },
    `<linearGradient id="hsg-rshort-bolt" x1="7.5" y1="5" x2="16.5" y2="19" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#fef08a"/>
      <stop offset="52%" stop-color="#fbbf24"/>
      <stop offset="100%" stop-color="#f97316"/>
    </linearGradient>`,
    `<path d="M13.2 4.8 7.4 13h4.2l-1 6.2 6-8.4h-4.1l.7-6Z" fill="url(#hsg-rshort-bolt)" stroke="#fffbeb" stroke-width="0.9" stroke-linejoin="round"/>
    <circle cx="16.8" cy="6.6" r="1.2" fill="#38bdf8"/>`,
  ),

  /** Faceted crystalline HDF5 local dataset prism badge */
  'object-local-hdf5': buildGlassTile(
    'olocal',
    { top: '#183f57', mid: '#0f283b', bot: '#091826', glow: '#2dd4bf', rim: '#99f6e4' },
    `<linearGradient id="hsg-olocal-hex" x1="6" y1="5.5" x2="18" y2="18.5" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#a7f3d0"/>
      <stop offset="52%" stop-color="#2dd4bf"/>
      <stop offset="100%" stop-color="#0284c7"/>
    </linearGradient>`,
    `<path d="M12 5.4 17.6 8.6v6.8L12 18.6l-5.6-3.2V8.6L12 5.4Z" fill="url(#hsg-olocal-hex)" fill-opacity="0.32" stroke="url(#hsg-olocal-hex)" stroke-width="1.55" stroke-linejoin="round"/>
    <path d="M12 5.4V12m0 0 5.6-3.4M12 12 6.4 8.6M12 12v6.6" stroke="#ccfbf1" stroke-opacity="0.82" stroke-width="1.1" stroke-linecap="round"/>
    <circle cx="12" cy="12" r="1.5" fill="#ffffff"/>`,
  ),

  /** Luminous provenance citation emblem for Simulation Data Credits */
  'status-credits': buildGlassTile(
    'scred',
    { top: '#3c2b16', mid: '#251a0f', bot: '#140e08', glow: '#fbbf24', rim: '#fde68a' },
    `<linearGradient id="hsg-scred-medallion" x1="6" y1="5.5" x2="18" y2="18.5" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#fef3c7"/>
      <stop offset="50%" stop-color="#fbbf24"/>
      <stop offset="100%" stop-color="#d97706"/>
    </linearGradient>`,
    `<circle cx="12" cy="10.2" r="4.4" fill="url(#hsg-scred-medallion)" fill-opacity="0.28" stroke="url(#hsg-scred-medallion)" stroke-width="1.5"/>
    <path d="M9.6 14.2 8.4 19l3.6-1.7 3.6 1.7-1.2-4.8" stroke="#fde68a" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>
    <circle cx="12" cy="10.2" r="1.45" fill="#fffbeb"/>`,
  ),

  /** Prismatic open-source repository constellation glyph for GitHub link */
  'status-github': buildGlassTile(
    'sghub',
    { top: '#242942', mid: '#171b2e', bot: '#0e1120', glow: '#818cf8', rim: '#c7d2fe' },
    `<linearGradient id="hsg-sghub-branch" x1="6.5" y1="6" x2="17.5" y2="18" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#e0e7ff"/>
      <stop offset="52%" stop-color="#818cf8"/>
      <stop offset="100%" stop-color="#38bdf8"/>
    </linearGradient>`,
    `<path d="M8.5 7.5v9M15.5 9.2a3.2 3.2 0 0 1-3.2 3.2H8.5" stroke="url(#hsg-sghub-branch)" stroke-width="1.8" stroke-linecap="round"/>
    <circle cx="8.5" cy="7.2" r="2" fill="#e0e7ff"/>
    <circle cx="15.5" cy="8.4" r="2" fill="#38bdf8"/>
    <circle cx="8.5" cy="16.8" r="2" fill="#a78bfa"/>`,
  ),

  /** Tabular emerald CSV data export glyph */
  'status-csv': buildGlassTile(
    'scsv',
    { top: '#13443c', mid: '#0d2a2a', bot: '#08171b', glow: '#34d399', rim: '#6ee7b7' },
    `<linearGradient id="hsg-scsv-grid" x1="5" y1="6" x2="19" y2="18" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#a7f3d0"/>
      <stop offset="55%" stop-color="#34d399"/>
      <stop offset="100%" stop-color="#22d3ee"/>
    </linearGradient>`,
    `<rect x="5.2" y="5.8" width="13.6" height="12.4" rx="2.4" stroke="url(#hsg-scsv-grid)" stroke-width="1.5" fill="rgba(52,211,153,0.14)"/>
    <path d="M5.6 10h12.8M10.2 10v8M14.6 10v8" stroke="url(#hsg-scsv-grid)" stroke-width="1.25" opacity="0.88"/>
    <path d="M7.6 14h1.4M11.6 14h1.8M15.8 14h1.2" stroke="#ecfdf5" stroke-width="1.35" stroke-linecap="round"/>`,
  ),

  /** Luminous spectral-line wave telemetry badge for active ion pill */
  'status-ion-wave': buildGlassTile(
    'sionw',
    { top: '#1c2b59', mid: '#121b3d', bot: '#0a0f26', glow: '#38bdf8', rim: '#7dd3fc' },
    `<linearGradient id="hsg-sionw-curve" x1="4.5" y1="12" x2="19.5" y2="12" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#38bdf8"/>
      <stop offset="50%" stop-color="#f472b6"/>
      <stop offset="100%" stop-color="#fbbf24"/>
    </linearGradient>`,
    `<path d="M4.5 9.5h3.2c1 0 1.5 6.8 2.6 6.8s1.5-8.6 2.7-8.6 1.6 6.4 2.7 6.4 1.2-4.6 2.3-4.6h1.5" stroke="url(#hsg-sionw-curve)" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/>
    <circle cx="13" cy="7.7" r="1.3" fill="#fef3c7"/>`,
  ),

  /** Pop-out companion window glass glyph */
  'action-popout': buildGlassTile(
    'apop',
    { top: '#1a3661', mid: '#112242', bot: '#0a1429', glow: '#38bdf8', rim: '#93c5fd' },
    `<linearGradient id="hsg-apop-arr" x1="7" y1="17" x2="18.5" y2="5.5" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#38bdf8"/>
      <stop offset="100%" stop-color="#fde68a"/>
    </linearGradient>`,
    `<path d="M13.5 5.5h5v5M18.5 5.5l-7 7" stroke="url(#hsg-apop-arr)" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/>
    <path d="M17.2 13.4v3.4a1.7 1.7 0 0 1-1.7 1.7H7.2a1.7 1.7 0 0 1-1.7-1.7V8.5a1.7 1.7 0 0 1 1.7-1.7h3.4" stroke="#bae6fd" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>`,
  ),

  /** Return-to-main workspace glass glyph */
  'action-return': buildGlassTile(
    'aret',
    { top: '#243054', mid: '#151d38', bot: '#0b1024', glow: '#a78bfa', rim: '#c4b5fd' },
    `<linearGradient id="hsg-aret-arr" x1="5.5" y1="10" x2="18.5" y2="17" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#e0e7ff"/>
      <stop offset="55%" stop-color="#a78bfa"/>
      <stop offset="100%" stop-color="#38bdf8"/>
    </linearGradient>`,
    `<path d="M10.2 6.8L5.8 11.2l4.4 4.4" stroke="url(#hsg-aret-arr)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
    <path d="M6.4 11.2h7.8a3.6 3.6 0 0 1 3.6 3.6v2.2" stroke="url(#hsg-aret-arr)" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/>`,
  ),

  /** Starlight quasar sightline beam glass glyph */
  'action-beam': buildGlassTile(
    'abeam',
    { top: '#432357', mid: '#25143a', bot: '#120a22', glow: '#f472b6', rim: '#fde68a' },
    `<linearGradient id="hsg-abeam-ray" x1="5" y1="19" x2="18.5" y2="5.5" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#38bdf8"/>
      <stop offset="55%" stop-color="#f472b6"/>
      <stop offset="100%" stop-color="#fef08a"/>
    </linearGradient>`,
    `<path d="M5.2 18.8L17.4 6.6" stroke="url(#hsg-abeam-ray)" stroke-width="2.1" stroke-linecap="round"/>
    <circle cx="17.6" cy="6.4" r="2.3" fill="#fef08a"/>
    <circle cx="17.6" cy="6.4" r="4.1" fill="#fbbf24" opacity="0.28"/>
    <path d="M8.8 11.2l4 4" stroke="#bae6fd" stroke-width="1.5" stroke-linecap="round"/>`,
  ),

  /** Save / Share bundle glass glyph */
  'action-share': buildGlassTile(
    'ashare',
    { top: '#14424b', mid: '#0d2633', bot: '#07141f', glow: '#22d3ee', rim: '#a5f3fc' },
    `<linearGradient id="hsg-ashare-up" x1="12" y1="5" x2="12" y2="18.5" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#fef08a"/>
      <stop offset="50%" stop-color="#38bdf8"/>
      <stop offset="100%" stop-color="#2dd4bf"/>
    </linearGradient>`,
    `<path d="M12 14.2V5.6M8.6 8.8L12 5.4l3.4 3.4" stroke="url(#hsg-ashare-up)" stroke-width="1.95" stroke-linecap="round" stroke-linejoin="round"/>
    <path d="M5.8 13.6v3.2a1.8 1.8 0 0 0 1.8 1.8h8.8a1.8 1.8 0 0 0 1.8-1.8v-3.2" stroke="#a5f3fc" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>`,
  ),
};

let renderInstanceSeq = 0;

/**
 * Render a HaloSight glossy prismatic-glass SVG icon as an inline HTML string.
 * Decorative SVGs always carry `aria-hidden="true"` and `focusable="false"`.
 * Each rendered instance suffixes its `<defs>` IDs so multiple mounts of the
 * same icon (including inside `hidden` / `display: none` containers) never
 * collide in the live DOM.
 */
export function renderShellGlassIcon(
  name: ShellGlassIconName,
  size = 16,
  extraClass = '',
): string {
  if (!Object.prototype.hasOwnProperty.call(SHELL_GLASS_ICONS, name)) return '';
  const safeSize = Number.isFinite(size) && size > 0 ? Math.round(size) : 16;
  const safeExtra = extraClass
    .replace(/[^A-Za-z0-9_\-\s]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const cls = safeExtra
    ? `hs-glass-icon hs-glass-icon--${name} ${safeExtra}`
    : `hs-glass-icon hs-glass-icon--${name}`;
  const suffix = `-i${++renderInstanceSeq}`;
  const body = SHELL_GLASS_ICONS[name]
    .replace(/\bid="(hsg-[^"]+)"/g, `id="$1${suffix}"`)
    .replace(/url\(#(hsg-[^)]+)\)/g, `url(#$1${suffix})`);
  return `<svg class="${cls}" width="${safeSize}" height="${safeSize}" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false">${body}</svg>`;
}
