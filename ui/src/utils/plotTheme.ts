/**
 * Canonical high-contrast (WCAG AAA) canvas plot theme shared across all science modals.
 * Eliminates duplicated per-modal `PlotTheme` interfaces and `getPlotTheme()` helpers.
 */

import { store } from '../state/store';

export interface PlotTheme {
  isLight: boolean;
  bg: string;
  panelBg: string;
  border: string;
  grid: string;
  axis: string;
  text: string;
  textSec: string;
  textMuted: string;
  muted: string;
  accent: string;
  cyan: string;
  cyanSoft: string;
  blue: string;
  indigo: string;
  emerald: string;
  emeraldSoft: string;
  teal: string;
  rose: string;
  roseSoft: string;
  coral: string;
  red: string;
  magenta: string;
  violet: string;
  orange: string;
  amber: string;
  gold: string;
  goldSoft: string;
  slate: string;
  ice: string;
  // Shaded band / regime overlays (CMB, LSS/BAO, Cosmic Rays)
  shadeBand: string;
  shadeReio: string;
  shadeSilk: string;
  shadeBao: string;
  dangerFill: string;
  goodFill: string;
  // Domain-specific semantic series tokens (CLOUDY, Cosmic Rays, pPXF, REBOUND)
  cool: string;
  heat: string;
  net: string;
  marker: string;
  ions: string[];
  combined: string;
  diffusion: string;
  streaming: string;
  thermal: string;
  magnetic: string;
  data: string;
  bestFit: string;
  gas: string;
  residual: string;
  band: string;
  feature: string;
  losvd: string;
  gaussRef: string;
  energy: string;
  angmom: string;
  megno: string;
  megnoRef: string;
}

const LIGHT_PLOT_THEME: PlotTheme = {
  isLight: true,
  bg: '#f8f8f5',
  panelBg: '#ffffff',
  border: 'rgba(17, 19, 24, 0.22)',
  grid: 'rgba(17, 19, 24, 0.10)',
  axis: 'rgba(17, 19, 24, 0.58)',
  text: '#111318',
  textSec: '#2c313c',
  textMuted: '#4b515e',
  muted: '#475569',
  accent: '#9a6508',
  cyan: '#0369a1',
  cyanSoft: 'rgba(3, 105, 161, 0.14)',
  blue: '#1d4ed8',
  indigo: '#4338ca',
  emerald: '#166534',
  emeraldSoft: 'rgba(4, 120, 87, 0.13)',
  teal: '#0f766e',
  rose: '#be123c',
  roseSoft: 'rgba(190, 18, 60, 0.13)',
  coral: '#be123c',
  red: '#b91c1c',
  magenta: '#be185d',
  violet: '#6d28d9',
  orange: '#c2410c',
  amber: '#92400e',
  gold: '#9a5b04',
  goldSoft: 'rgba(154, 91, 4, 0.14)',
  slate: '#475569',
  ice: '#0284c7',
  shadeBand: 'rgba(3, 105, 161, 0.09)',
  shadeReio: 'rgba(3, 105, 161, 0.11)',
  shadeSilk: 'rgba(109, 40, 217, 0.08)',
  shadeBao: 'rgba(154, 101, 8, 0.14)',
  dangerFill: 'rgba(185, 28, 28, 0.11)',
  goodFill: 'rgba(21, 128, 61, 0.11)',
  cool: '#0369a1',
  heat: '#be123c',
  net: '#111318',
  marker: '#9a6508',
  ions: [
    '#111318',
    '#0369a1',
    '#0284c7',
    '#047857',
    '#0f766e',
    '#b45309',
    '#7c3aed',
    '#be123c',
    '#c2410c',
    '#475569',
  ],
  combined: '#b45309',
  diffusion: '#0369a1',
  streaming: '#7c3aed',
  thermal: '#374151',
  magnetic: '#0f766e',
  data: '#334155',
  bestFit: '#b45309',
  gas: '#0f766e',
  residual: '#1d4ed8',
  band: 'rgba(29, 78, 216, 0.12)',
  feature: 'rgba(109, 40, 217, 0.55)',
  losvd: '#b45309',
  gaussRef: '#64748b',
  energy: '#0369a1',
  angmom: '#047857',
  megno: '#be123c',
  megnoRef: '#b45309',
};

const DARK_PLOT_THEME: PlotTheme = {
  isLight: false,
  bg: '#090b10',
  panelBg: '#0d1017',
  border: 'rgba(255, 255, 255, 0.16)',
  grid: 'rgba(255, 255, 255, 0.08)',
  axis: 'rgba(226, 232, 240, 0.55)',
  text: '#f4f5f7',
  textSec: '#c4cbd8',
  textMuted: '#8d96a8',
  muted: '#94a3b8',
  accent: '#eab308',
  cyan: '#38bdf8',
  cyanSoft: 'rgba(56, 189, 248, 0.16)',
  blue: '#60a5fa',
  indigo: '#818cf8',
  emerald: '#4ade80',
  emeraldSoft: 'rgba(52, 211, 153, 0.14)',
  teal: '#2dd4bf',
  rose: '#fb7185',
  roseSoft: 'rgba(251, 113, 133, 0.14)',
  coral: '#fb7185',
  red: '#f87171',
  magenta: '#f472b6',
  violet: '#a78bfa',
  orange: '#fb923c',
  amber: '#f59e0b',
  gold: '#f5b942',
  goldSoft: 'rgba(245, 185, 66, 0.17)',
  slate: '#94a3b8',
  ice: '#7dd3fc',
  shadeBand: 'rgba(56, 189, 248, 0.11)',
  shadeReio: 'rgba(56, 189, 248, 0.12)',
  shadeSilk: 'rgba(167, 139, 250, 0.10)',
  shadeBao: 'rgba(234, 179, 8, 0.16)',
  dangerFill: 'rgba(248, 113, 113, 0.13)',
  goodFill: 'rgba(74, 222, 128, 0.11)',
  cool: '#38bdf8',
  heat: '#fb7185',
  net: '#f4f5f7',
  marker: '#e2b56b',
  ions: [
    '#e2e8f0',
    '#38bdf8',
    '#60a5fa',
    '#4ade80',
    '#2dd4bf',
    '#f59e0b',
    '#c084fc',
    '#fb7185',
    '#fb923c',
    '#94a3b8',
  ],
  combined: '#f5b942',
  diffusion: '#38bdf8',
  streaming: '#c084fc',
  thermal: '#cbd5e1',
  magnetic: '#2dd4bf',
  data: '#cbd5e1',
  bestFit: '#f59e0b',
  gas: '#2dd4bf',
  residual: '#38bdf8',
  band: 'rgba(56, 189, 248, 0.16)',
  feature: 'rgba(167, 139, 250, 0.65)',
  losvd: '#fbbf24',
  gaussRef: '#94a3b8',
  energy: '#38bdf8',
  angmom: '#34d399',
  megno: '#fb7185',
  megnoRef: '#f59e0b',
};

export function getPlotTheme(overrideLight?: boolean): PlotTheme {
  const isLight =
    overrideLight !== undefined
      ? overrideLight
      : store.get().theme === 'light' ||
        (typeof document !== 'undefined' &&
          document.documentElement?.getAttribute?.('data-theme') === 'light');
  return isLight ? LIGHT_PLOT_THEME : DARK_PLOT_THEME;
}
