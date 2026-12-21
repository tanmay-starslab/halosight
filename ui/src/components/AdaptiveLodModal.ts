/**
 * Wave 53A — Simulation-Driven Adaptive Spatial LOD Studio (`AdaptiveLodModal`).
 *
 * Interactive Sparse Voxel Octree (SVO), Seamless Ghost-Apron (`18^3`) GPU Brick Atlas &
 * Frustum-Streaming Ray-Marcher Inspector:
 *   - Simulation-Driven (`h_min < alpha * dx` + `|grad log rho|`, `|grad log T|`, Mach) vs
 *     Origin-Pinned (`r = 0`) side-by-side comparison.
 *   - High-DPI Midplane Density Slice + Adaptive Octree Brick Wireframe Overlay `<canvas>`.
 *   - High-DPI Octree Level Histogram & VRAM Savings vs Uniform `512^3`/`1024^3` `<canvas>`.
 *   - Clickable Off-Center Refinement Hotspots table with 1-click "Inspect in 3D".
 *   - Live `/api/volume/svo-bricks` frustum culling, coarse-to-fine progressive streaming,
 *     sightline priority boost & Beer-Lambert step-correction diagnostics.
 */

import { API_BASE } from '../api/client';
import { store } from '../state/store';
import { setupHiDpiCanvas } from '../utils/canvasHiDpi';
import { drawMathText, escapeHtml, formatMathHtml } from '../utils/mathFormat';
import { safeFixed } from '../utils/safeFormat';
import { uisfx } from '../utils/uisfx';
import { iconSvg } from './IconSprite';
import type { AdaptiveLodBrick3D, AdaptiveLodViewportState } from './Viewport3D';

import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { bindBackdropClickGuard } from '../lib/modalOverlayGuard';
import { UI_SANS, UI_MONO } from '../utils/typography';
import { joinInlineParts, setInlineParts } from '../lib/inlineParts';
export interface AdaptiveLodModalOptions {
  onNotify?: (message: string, sub?: string) => void;
  onSyncViewportLod?: (state: AdaptiveLodViewportState) => void;
  onInspectHotspot?: (hotspot: RefinementHotspot, state: AdaptiveLodViewportState) => void;
  onClose?: () => void;
}

export interface SvoLevelStat {
  depth: number;
  voxel_size_kpc: number;
  total_nodes: number;
  leaf_nodes: number;
  non_empty_leaves: number;
  empty_leaves: number;
  vram_mb: number;
}

export interface RefinementHotspot {
  node_id: number;
  morton_key: number;
  depth: number;
  center_kpc: [number, number, number];
  half_size_kpc: number;
  radius_kpc: number;
  voxel_size_kpc: number;
  peak_val: number;
  gradient_score: number;
  cell_count: number;
  is_off_center: boolean;
  classification: string;
}

interface SliceBrickBox {
  node_id: number;
  depth: number;
  u0: number;
  v0: number;
  u1: number;
  v1: number;
  empty: boolean;
  gradient_score: number;
  is_hotspot: boolean;
}

interface SvoMidplaneSlice {
  axis: string;
  resolution: number;
  domain_half_size_kpc: number;
  min_val: number;
  max_val: number;
  values: number[];
  bricks: SliceBrickBox[];
}

interface OriginPinnedComparison {
  total_nodes: number;
  non_empty_leaf_nodes: number;
  empty_space_skip_pct: number;
  total_bricks_vram_mb: number;
  level_histogram: SvoLevelStat[];
  slice_bricks: SliceBrickBox[];
  off_center_resolution_gain: number;
  off_center_hotspot_radius_kpc: number;
  adaptive_hotspot_dx_kpc: number;
  origin_pinned_hotspot_dx_kpc: number;
}

interface SvoManifestResponse {
  source_label: string;
  field: string;
  units: string;
  refinement_mode: 'simulation_driven' | 'origin_pinned';
  max_depth: number;
  brick_size: number;
  padded_brick_size: number;
  voxels_per_brick: number;
  bytes_per_brick: number;
  domain_center_kpc: [number, number, number];
  domain_half_size_kpc: number;
  finest_voxel_kpc: number;
  coarsest_voxel_kpc: number;
  effective_uniform_dim: number;
  total_nodes: number;
  leaf_nodes: number;
  non_empty_leaf_nodes: number;
  empty_leaf_nodes: number;
  empty_space_skip_pct: number;
  vram_budget_mb: number;
  total_bricks_vram_mb: number;
  uniform_equiv_vram_mb: number;
  uniform_512_vram_mb: number;
  uniform_1024_vram_mb: number;
  memory_savings_factor: number;
  estimated_raymarch_speedup: number;
  cache_hit: boolean;
  level_histogram: SvoLevelStat[];
  hotspots: RefinementHotspot[];
  midplane_slice: SvoMidplaneSlice;
  wireframe_bricks: AdaptiveLodBrick3D[];
  origin_pinned_baseline?: OriginPinnedComparison | null;
  elapsed_ms: number;
}

interface StreamedBrickPayload {
  node_id: number;
  depth: number;
  tier: 'coarse_fallback' | 'fine_leaf';
  morton_key: number;
  center_kpc: [number, number, number];
  half_size_kpc: number;
  voxel_size_kpc: number;
  logical_dim: number;
  padded_dim: number;
  priority_score: number;
  intersects_sightline: boolean;
  beer_lambert_step_scale: number;
  min_val: number;
  max_val: number;
  non_empty_voxels?: number;
  vram_bytes: number;
}

interface SvoBricksResponse {
  source_label: string;
  field: string;
  refinement_mode: string;
  domain_center_kpc?: [number, number, number];
  domain_half_size_kpc?: number;
  total_non_empty_bricks: number;
  frustum_visible_bricks: number;
  frustum_culled_bricks: number;
  frustum_cull_pct: number;
  vram_budget_mb: number;
  resident_vram_mb: number;
  vram_budget_bytes: number;
  resident_vram_bytes: number;
  evicted_count: number;
  progressive_coarse_count: number;
  fine_leaf_count: number;
  beer_lambert_step_ref_kpc: number;
  bricks: StreamedBrickPayload[];
  elapsed_ms: number;
}

const STYLE_ID = 'cgs-adaptive-lod-modal-styles';

const DEPTH_COLORS_DARK = ['#64748b', '#22d3ee', '#38bdf8', '#fbbf24', '#f43f5e', '#c084fc'];
const DEPTH_COLORS_LIGHT = ['#475569', '#0e7490', '#1d4ed8', '#b45309', '#be123c', '#7e22ce'];

function getCanvasPalette() {
  const isLight = document.documentElement.getAttribute('data-theme') === 'light';
  if (isLight) {
    return {
      isLight: true,
      bg: '#f8fafc',
      plotBg: '#ffffff',
      grid: 'rgba(15, 23, 42, 0.10)',
      axis: 'rgba(15, 23, 42, 0.58)',
      text: '#0f172a',
      muted: '#475569',
      gold: '#b45309',
      emerald: '#047857',
      cyan: '#0e7490',
      blue: '#1d4ed8',
      coral: '#be123c',
      emptyBar: 'rgba(100, 116, 139, 0.28)',
      depthColors: DEPTH_COLORS_LIGHT,
    };
  }
  return {
    isLight: false,
    bg: '#0c1018',
    plotBg: '#0f1623',
    grid: 'rgba(148, 163, 184, 0.14)',
    axis: 'rgba(203, 213, 225, 0.55)',
    text: '#f1f5f9',
    muted: '#94a3b8',
    gold: '#fbbf24',
    emerald: '#34d399',
    cyan: '#22d3ee',
    blue: '#60a5fa',
    coral: '#fb7185',
    emptyBar: 'rgba(148, 163, 184, 0.24)',
    depthColors: DEPTH_COLORS_DARK,
  };
}

function sampleThermalRgb(t: number, cvdSafe: boolean): [number, number, number] {
  const u = Number.isFinite(t) ? Math.max(0, Math.min(1, t)) : 0;
  if (cvdSafe) {
    // Cividis-like perceptual ramp (colorblind-safe)
    const r = Math.round(255 * Math.min(1, Math.max(0, 0.02 + 0.96 * Math.pow(u, 1.35))));
    const g = Math.round(255 * Math.min(1, Math.max(0, 0.12 + 0.78 * u)));
    const b = Math.round(255 * Math.min(1, Math.max(0, 0.30 + 0.35 * Math.sin(u * Math.PI) - 0.12 * u)));
    return [r, g, b];
  }
  // Inferno/Magma-inspired astrophysical density colormap
  const stops: Array<[number, number, number, number]> = [
    [0.0, 9, 12, 24],
    [0.25, 42, 24, 92],
    [0.5, 136, 40, 118],
    [0.75, 224, 108, 48],
    [1.0, 252, 242, 168],
  ];
  for (let i = 0; i < stops.length - 1; i++) {
    const a = stops[i];
    const b = stops[i + 1];
    if (u >= a[0] && u <= b[0]) {
      const f = (u - a[0]) / Math.max(1e-6, b[0] - a[0]);
      return [
        Math.round(a[1] + (b[1] - a[1]) * f),
        Math.round(a[2] + (b[2] - a[2]) * f),
        Math.round(a[3] + (b[3] - a[3]) * f),
      ];
    }
  }
  return [252, 242, 168];
}

function ensureStyles(): void {
  if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
.svo-modal-card {
  width: min(1220px, 95vw);
  max-height: min(90vh, 880px);
  display: flex;
  flex-direction: column;
  background: var(--bg-panel, #111622);
  border: 1px solid var(--border-strong, rgba(255, 255, 255, 0.14));
  border-radius: 16px;
  box-shadow: 0 28px 80px rgba(0, 0, 0, 0.56);
  color: var(--text-primary, #f1f5f9);
  overflow: hidden;
}
[data-theme="light"] .svo-modal-card {
  background: #fafaf8;
  border-color: rgba(15, 23, 42, 0.15);
  box-shadow: 0 24px 70px rgba(15, 23, 42, 0.18);
  color: #0f172a;
}
.svo-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  padding: 14px 18px;
  border-bottom: 1px solid var(--border-hairline, rgba(255, 255, 255, 0.09));
}
[data-theme="light"] .svo-header {
  border-bottom-color: rgba(15, 23, 42, 0.10);
}
.svo-title-block {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.svo-title-row {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.svo-title {
  margin: 0;
  font-size: 16px;
  font-weight: 650;
  letter-spacing: -0.015em;
}
.svo-badge {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  background: rgba(217, 164, 65, 0.16);
  color: #e8c373;
  border: 1px solid rgba(217, 164, 65, 0.36);
}
[data-theme="light"] .svo-badge {
  background: rgba(180, 83, 9, 0.10);
  color: #92400e;
  border-color: rgba(180, 83, 9, 0.30);
}
.svo-subtitle {
  margin: 0;
  font-size: 12px;
  color: var(--text-muted, #94a3b8);
}
[data-theme="light"] .svo-subtitle {
  color: #475569;
}
.svo-header-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}
.svo-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 14px 18px 18px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.svo-controls-bar {
  display: grid;
  grid-template-columns: repeat(6, minmax(0, 1fr));
  gap: 10px 14px;
  padding: 12px 14px;
  border-radius: 12px;
  background: rgba(255, 255, 255, 0.03);
  border: 1px solid var(--border-hairline, rgba(255, 255, 255, 0.08));
}
@media (max-width: 960px) {
  .svo-controls-bar {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
[data-theme="light"] .svo-controls-bar {
  background: #f1f5f9;
  border-color: rgba(15, 23, 42, 0.10);
}
.svo-ctrl {
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
}
.svo-ctrl-label {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 11px;
  font-weight: 600;
  color: var(--text-muted, #94a3b8);
  text-transform: uppercase;
  letter-spacing: 0.04em;
}
[data-theme="light"] .svo-ctrl-label {
  color: #475569;
}
.svo-ctrl-val {
  font-family: ${UI_MONO};
  font-size: 11px;
  color: var(--text-primary, #f1f5f9);
  text-transform: none;
}
[data-theme="light"] .svo-ctrl-val {
  color: #0f172a;
}
.svo-seg {
  display: inline-flex;
  border-radius: 8px;
  background: rgba(15, 23, 42, 0.45);
  border: 1px solid rgba(255, 255, 255, 0.10);
  padding: 2px;
  gap: 2px;
}
[data-theme="light"] .svo-seg {
  background: #e2e8f0;
  border-color: rgba(15, 23, 42, 0.12);
}
.svo-seg-btn {
  flex: 1;
  appearance: none;
  border: 0;
  border-radius: 6px;
  padding: 5px 8px;
  font-size: 11.5px;
  font-weight: 600;
  background: transparent;
  color: var(--text-muted, #94a3b8);
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 120ms ease, color 120ms ease;
}
[data-theme="light"] .svo-seg-btn {
  color: #475569;
}
.svo-seg-btn.active {
  background: rgba(217, 164, 65, 0.22);
  color: #f4d38c;
}
[data-theme="light"] .svo-seg-btn.active {
  background: #ffffff;
  color: #92400e;
  box-shadow: 0 1px 3px rgba(15, 23, 42, 0.12);
}
.svo-select {
  height: 30px;
  border-radius: 8px;
  border: 1px solid var(--border-strong, rgba(255, 255, 255, 0.14));
  background: rgba(15, 23, 42, 0.55);
  color: var(--text-primary, #f1f5f9);
  padding: 0 8px;
  font-size: 12px;
  font-weight: 500;
}
[data-theme="light"] .svo-select {
  background: #ffffff;
  border-color: rgba(15, 23, 42, 0.18);
  color: #0f172a;
}
.svo-range {
  width: 100%;
  accent-color: #d9a441;
  cursor: pointer;
}
.svo-toggle-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.svo-btn {
  appearance: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 30px;
  padding: 0 11px;
  border-radius: 8px;
  border: 1px solid var(--border-strong, rgba(255, 255, 255, 0.14));
  background: rgba(255, 255, 255, 0.05);
  color: var(--text-primary, #f1f5f9);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 120ms ease, border-color 120ms ease;
}
[data-theme="light"] .svo-btn {
  background: #ffffff;
  border-color: rgba(15, 23, 42, 0.16);
  color: #0f172a;
}
.svo-btn:hover {
  background: rgba(255, 255, 255, 0.11);
}
[data-theme="light"] .svo-btn:hover {
  background: #f1f5f9;
}
.svo-btn.active,
.svo-btn-primary {
  background: rgba(217, 164, 65, 0.22);
  border-color: rgba(217, 164, 65, 0.52);
  color: #f6d892;
}
[data-theme="light"] .svo-btn.active,
[data-theme="light"] .svo-btn-primary {
  background: rgba(180, 83, 9, 0.12);
  border-color: rgba(180, 83, 9, 0.44);
  color: #92400e;
}
.svo-kpi-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 10px;
}
@media (max-width: 900px) {
  .svo-kpi-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
.svo-kpi-card {
  padding: 10px 12px;
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.03);
  border: 1px solid var(--border-hairline, rgba(255, 255, 255, 0.08));
  display: flex;
  flex-direction: column;
  gap: 3px;
}
[data-theme="light"] .svo-kpi-card {
  background: #ffffff;
  border-color: rgba(15, 23, 42, 0.10);
}
.svo-kpi-label {
  font-size: 11px;
  font-weight: 600;
  color: var(--text-muted, #94a3b8);
}
[data-theme="light"] .svo-kpi-label {
  color: #475569;
}
.svo-kpi-val {
  font-family: ${UI_MONO};
  font-size: 18px;
  font-weight: 700;
  color: var(--text-primary, #f8fafc);
}
[data-theme="light"] .svo-kpi-val {
  color: #0f172a;
}
.svo-kpi-sub {
  font-size: 11px;
  color: var(--text-muted, #94a3b8);
}
[data-theme="light"] .svo-kpi-sub {
  color: #475569;
}
.svo-viz-grid {
  display: grid;
  grid-template-columns: 1.08fr 0.92fr;
  gap: 14px;
}
@media (max-width: 960px) {
  .svo-viz-grid {
    grid-template-columns: 1fr;
  }
}
.svo-panel {
  border-radius: 12px;
  background: rgba(255, 255, 255, 0.025);
  border: 1px solid var(--border-hairline, rgba(255, 255, 255, 0.08));
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}
[data-theme="light"] .svo-panel {
  background: #ffffff;
  border-color: rgba(15, 23, 42, 0.10);
}
.svo-panel-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.svo-panel-title {
  margin: 0;
  font-size: 13px;
  font-weight: 650;
}
.svo-panel-meta {
  font-family: ${UI_MONO};
  font-size: 11px;
  color: var(--text-muted, #94a3b8);
}
[data-theme="light"] .svo-panel-meta {
  color: #475569;
}
.svo-canvas-wrap {
  position: relative;
  width: 100%;
  height: 310px;
  border-radius: 8px;
  overflow: hidden;
  border: 1px solid var(--border-hairline, rgba(255, 255, 255, 0.08));
}
[data-theme="light"] .svo-canvas-wrap {
  border-color: rgba(15, 23, 42, 0.12);
}
.svo-canvas {
  width: 100%;
  height: 100%;
  display: block;
}
.svo-stream-strip {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 16px;
  padding: 9px 12px;
  border-radius: 10px;
  background: rgba(34, 211, 238, 0.07);
  border: 1px solid rgba(34, 211, 238, 0.24);
  font-size: 12px;
}
[data-theme="light"] .svo-stream-strip {
  background: rgba(14, 116, 144, 0.07);
  border-color: rgba(14, 116, 144, 0.24);
}
.svo-stream-metrics {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  font-family: ${UI_MONO};
  font-size: 11.5px;
}
.svo-sep {
  display: inline-block;
  width: 1px;
  height: 12px;
  background: var(--border-strong, rgba(255, 255, 255, 0.18));
}
[data-theme="light"] .svo-sep {
  background: rgba(15, 23, 42, 0.20);
}
.svo-table-wrap {
  overflow-x: auto;
}
.svo-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12px;
}
.svo-table th {
  text-align: left;
  padding: 7px 9px;
  font-size: 11px;
  font-weight: 650;
  color: var(--text-muted, #94a3b8);
  border-bottom: 1px solid var(--border-hairline, rgba(255, 255, 255, 0.10));
  white-space: nowrap;
}
[data-theme="light"] .svo-table th {
  color: #475569;
  border-bottom-color: rgba(15, 23, 42, 0.12);
}
.svo-table td {
  padding: 7px 9px;
  border-bottom: 1px solid var(--border-hairline, rgba(255, 255, 255, 0.06));
  white-space: nowrap;
}
[data-theme="light"] .svo-table td {
  border-bottom-color: rgba(15, 23, 42, 0.08);
}
.svo-table tr:hover td {
  background: rgba(255, 255, 255, 0.03);
}
[data-theme="light"] .svo-table tr:hover td {
  background: rgba(15, 23, 42, 0.03);
}
.svo-pill-tag {
  display: inline-flex;
  align-items: center;
  padding: 2px 7px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 600;
  background: rgba(56, 189, 248, 0.14);
  color: #7dd3fc;
  border: 1px solid rgba(56, 189, 248, 0.30);
}
.svo-pill-tag.off-center {
  background: rgba(244, 63, 94, 0.14);
  color: #fda4af;
  border-color: rgba(244, 63, 94, 0.32);
}
[data-theme="light"] .svo-pill-tag {
  background: rgba(29, 78, 216, 0.10);
  color: #1e40af;
  border-color: rgba(29, 78, 216, 0.25);
}
[data-theme="light"] .svo-pill-tag.off-center {
  background: rgba(190, 18, 60, 0.10);
  color: #9f1239;
  border-color: rgba(190, 18, 60, 0.28);
}

    @media (prefers-reduced-motion: reduce) {
      .svo-seg-btn,
      .svo-btn {
        animation: none !important;
        transition: none !important;
      }
    }
`;
  document.head.appendChild(style);
}

function depthColor(colors: string[], rawDepth: unknown): string {
  const d = typeof rawDepth === 'number' && Number.isFinite(rawDepth) ? Math.floor(rawDepth) : 0;
  return colors[Math.max(0, Math.min(d, colors.length - 1))];
}

function toFiniteNonNegInt(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.floor(value)
    : fallback;
}

function toPositiveFiniteOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback;
}

function toFiniteTuple3(
  value: unknown,
  fallback: [number, number, number],
): [number, number, number] {
  if (
    Array.isArray(value) &&
    value.length === 3 &&
    typeof value[0] === 'number' &&
    typeof value[1] === 'number' &&
    typeof value[2] === 'number' &&
    Number.isFinite(value[0]) &&
    Number.isFinite(value[1]) &&
    Number.isFinite(value[2])
  ) {
    return [value[0], value[1], value[2]];
  }
  return fallback;
}

function hotspotLabel(classification: unknown): string {
  return typeof classification === 'string' && classification.trim()
    ? classification.trim()
    : 'Hotspot';
}

function parsePositiveFinite(value: unknown): number | null {
  if (value == null || typeof value === 'boolean') return null;
  if (typeof value === 'string' && value.trim() === '') return null;
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

export function clampLodDepth(value: unknown, fallback = 4): number {
  const n = parsePositiveFinite(value);
  if (n === null) return fallback;
  return Math.max(2, Math.min(5, Math.round(n)));
}

export function clampVramBudgetMb(value: unknown, fallback = 256): number {
  const n = parsePositiveFinite(value);
  if (n === null) return fallback;
  return Math.max(64, Math.min(512, Math.round(n)));
}

export function clampGradThreshold(value: unknown, fallback = 0.35): number {
  const n = parsePositiveFinite(value);
  if (n === null) return fallback;
  return Math.max(0.1, Math.min(1.2, n));
}

export function clampSightlineBoost(value: unknown, fallback = 4.0): number {
  const n = parsePositiveFinite(value);
  if (n === null) return fallback;
  return Math.max(1.0, Math.min(8.0, n));
}

export class AdaptiveLodModal {
  private _focusTrap: ModalFocusTrap | null = null;
  readonly el: HTMLElement;
  private openState = false;
  private requestSeq = 0;
  private manifest: SvoManifestResponse | null = null;
  private bricksPlan: SvoBricksResponse | null = null;
  private selectedHotspotId: number | null = null;

  // Interactive parameters
  private refinementMode: 'simulation_driven' | 'origin_pinned' = 'simulation_driven';
  private compareSplit = false;
  private field = 'nH';
  private maxDepth = 4;
  private gradThreshold = 0.35;
  private vramBudgetMb = 256;
  private sightlineBoost = 4.0;
  private wireframe3dEnabled = false;
  private progressiveStreamingEnabled = true;

  private sliceCanvas!: HTMLCanvasElement;
  private histCanvas!: HTMLCanvasElement;
  private kpiGridEl!: HTMLElement;
  private hotspotTbodyEl!: HTMLElement;
  private streamMetricsEl!: HTMLElement;
  private statusEl!: HTMLElement;
  private sliceMetaEl!: HTMLElement;
  private histMetaEl!: HTMLElement;
  private wireframeBtn!: HTMLButtonElement;
  private streamingBtn!: HTMLButtonElement;
  private unsubStore: (() => void) | null = null;
  private listenerAbort = new AbortController();
  private unbindBackdropClick: (() => void) | null = null;

  constructor(private opts: AdaptiveLodModalOptions = {}) {
    ensureStyles();
    this.el = document.createElement('div');
    this.el.className = 'modal-backdrop';
    this.el.dataset.modalId = 'adaptiveLod';
    this.el.setAttribute('aria-hidden', 'true');
    this.renderShell();
    this.bindEvents();

    this.unsubStore = store.subscribe((_state, changed) => {
      if (this.destroyed || !this.openState || !changed || typeof changed.has !== 'function') return;
      if (changed.has('theme') || changed.has('colorblindSafe')) {
        this.redrawAllCanvases();
      }
      if (changed.has('activeObject')) {
        void this.fetchManifestAndBricks();
      }
    });
  }

  private renderShell(): void {
    this.el.innerHTML = `
      <div class="svo-modal-card" role="dialog" aria-modal="true" aria-label="Adaptive Spatial LOD" tabindex="-1">
        <div class="svo-header">
          <div class="svo-title-block">
            <div class="svo-title-row">
              <h2 class="svo-title">Adaptive Spatial LOD (SVO &amp; Brick Atlas)</h2>
              <span class="svo-badge">${formatMathHtml('18^3 Ghost-Apron Bricks')}</span>
            </div>
            <p class="svo-subtitle">
              ${formatMathHtml(
                'Simulation-driven Sparse Voxel Octree ($h_{\\min} < \\alpha \\Delta x$ and $|\\nabla\\log\\rho|, |\\nabla\\log T|$) with empty-space skipping and Beer-Lambert step correction',
              )}
            </p>
          </div>
          <div class="svo-header-actions">
            <button type="button" class="svo-btn" data-action="toggle-wireframe" aria-pressed="false">
              ${iconSvg('ifu-cube', 13)}
              <span>3D Brick Wireframe</span>
            </button>
            <button type="button" class="svo-btn active" data-action="toggle-streaming" aria-pressed="true">
              ${iconSvg('sliders', 13)}
              <span>Progressive SVO</span>
            </button>
            <button type="button" class="icon-btn" data-action="close" aria-label="Close Adaptive Spatial LOD">
              ${iconSvg('close', 14)}
            </button>
          </div>
        </div>

        <div class="svo-body">
          <div class="svo-controls-bar">
            <div class="svo-ctrl" style="grid-column: span 3;">
              <div class="svo-ctrl-label">
                <span>Refinement Mode</span>
                <span class="svo-ctrl-val" data-slot="mode-val">Simulation-Driven</span>
              </div>
              <div class="svo-seg" role="group" aria-label="Refinement Mode">
                <button type="button" class="svo-seg-btn active" data-mode="simulation_driven" aria-pressed="true">
                  ${formatMathHtml('Simulation-Driven ($h + |\\nabla|$)')}
                </button>
                <button type="button" class="svo-seg-btn" data-mode="origin_pinned" aria-pressed="false">
                  ${formatMathHtml('Origin-Pinned ($r = 0$)')}
                </button>
                <button type="button" class="svo-seg-btn" data-mode="split_compare" aria-pressed="false">
                  Split Compare
                </button>
              </div>
            </div>

            <div class="svo-ctrl" style="grid-column: span 1;">
              <div class="svo-ctrl-label">
                <span>Field</span>
                <span class="svo-ctrl-val" data-slot="field-val">nH</span>
              </div>
              <select class="svo-select" data-input="field" aria-label="Scalar Field">
                <option value="nH" selected>Gas Density (nH)</option>
                <option value="T">Temperature (T)</option>
                <option value="Pth">Thermal Pressure (Pth)</option>
                <option value="K">Entropy (K)</option>
                <option value="EM">Emission Measure (EM)</option>
                <option value="Mach">Shock Mach Number</option>
                <option value="OVI">O VI Ion Density</option>
                <option value="HI">H I Neutral Density</option>
              </select>
            </div>

            <div class="svo-ctrl" style="grid-column: span 2;">
              <div class="svo-ctrl-label">
                <span>Max Octree Depth</span>
                <span class="svo-ctrl-val" data-slot="depth-val">L4 (256³)</span>
              </div>
              <div class="svo-seg" role="group" aria-label="Max Octree Depth">
                <button type="button" class="svo-seg-btn" data-depth="2" aria-pressed="false">L2</button>
                <button type="button" class="svo-seg-btn" data-depth="3" aria-pressed="false">L3</button>
                <button type="button" class="svo-seg-btn active" data-depth="4" aria-pressed="true">L4</button>
                <button type="button" class="svo-seg-btn" data-depth="5" aria-pressed="false">L5</button>
              </div>
            </div>

            <div class="svo-ctrl" style="grid-column: span 2;">
              <div class="svo-ctrl-label">
                <span>Gradient Threshold</span>
                <span class="svo-ctrl-val" data-slot="grad-val">0.35 dex</span>
              </div>
              <input class="svo-range" type="range" min="0.10" max="1.20" step="0.05" value="0.35" data-input="grad" aria-label="Gradient Sensitivity Threshold" />
            </div>

            <div class="svo-ctrl" style="grid-column: span 2;">
              <div class="svo-ctrl-label">
                <span>VRAM Budget</span>
                <span class="svo-ctrl-val" data-slot="vram-val">256 MB</span>
              </div>
              <div class="svo-seg" role="group" aria-label="VRAM Budget">
                <button type="button" class="svo-seg-btn" data-vram="64" aria-pressed="false">64</button>
                <button type="button" class="svo-seg-btn" data-vram="128" aria-pressed="false">128</button>
                <button type="button" class="svo-seg-btn active" data-vram="256" aria-pressed="true">256</button>
                <button type="button" class="svo-seg-btn" data-vram="512" aria-pressed="false">512</button>
              </div>
            </div>

            <div class="svo-ctrl" style="grid-column: span 2;">
              <div class="svo-ctrl-label">
                <span>Sightline Priority Boost</span>
                <span class="svo-ctrl-val" data-slot="boost-val">4.0x</span>
              </div>
              <input class="svo-range" type="range" min="1.0" max="8.0" step="0.5" value="4.0" data-input="boost" aria-label="Sightline Priority Boost" />
            </div>
          </div>

          <div class="svo-kpi-grid" data-slot="kpi-grid"></div>

          <div class="svo-viz-grid">
            <div class="svo-panel">
              <div class="svo-panel-head">
                <h3 class="svo-panel-title">Midplane Slice &amp; Adaptive Octree Brick Wireframe</h3>
                <span class="svo-panel-meta" data-slot="slice-meta">Loading…</span>
              </div>
              <div class="svo-canvas-wrap">
                <canvas role="img" class="svo-canvas" data-canvas="slice" aria-label="Midplane Slice & Adaptive Octree Brick Wireframe plot"></canvas>
              </div>
            </div>

            <div class="svo-panel">
              <div class="svo-panel-head">
                <h3 class="svo-panel-title">Octree Level Histogram &amp; VRAM Savings</h3>
                <span class="svo-panel-meta" data-slot="hist-meta">Loading…</span>
              </div>
              <div class="svo-canvas-wrap">
                <canvas role="img" class="svo-canvas" data-canvas="hist" aria-label="Octree Level Histogram & VRAM Savings plot"></canvas>
              </div>
            </div>
          </div>

          <div class="svo-stream-strip">
            <div class="svo-stream-metrics" data-slot="stream-metrics">
              <span>Frustum streaming initializing…</span>
            </div>
            <div class="svo-toggle-row">
              <span class="svo-panel-meta" data-slot="status-text" role="status" aria-live="polite">Ready</span>
              <button type="button" class="svo-btn svo-btn-primary" data-action="stream-bricks">
                ${iconSvg('refresh', 13)}
                <span>Stream Frustum Bricks</span>
              </button>
            </div>
          </div>

          <div class="svo-panel">
            <div class="svo-panel-head">
              <h3 class="svo-panel-title">Off-Center Refinement Hotspots (Non-Origin-Pinned Detection)</h3>
              <span class="svo-panel-meta">Click any hotspot to highlight its 3D octree brick in the WebGL2 viewport</span>
            </div>
            <div class="svo-table-wrap">
              <table class="svo-table">
                <thead>
                  <tr>
                    <th>#</th>
                    <th>Structure Class</th>
                    <th>${formatMathHtml('Radius $r$ [kpc]')}</th>
                    <th>Depth</th>
                    <th>${formatMathHtml('Voxel $\\Delta x$ [kpc]')}</th>
                    <th>Peak Scalar</th>
                    <th>Gradient Score</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody data-slot="hotspot-tbody">
                  <tr><td colspan="8" style="text-align:center;opacity:0.7;">Computing adaptive octree…</td></tr>
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>
    `;

    this.sliceCanvas = this.el.querySelector<HTMLCanvasElement>('[data-canvas="slice"]')!;
    this.histCanvas = this.el.querySelector<HTMLCanvasElement>('[data-canvas="hist"]')!;
    this.kpiGridEl = this.el.querySelector<HTMLElement>('[data-slot="kpi-grid"]')!;
    this.hotspotTbodyEl = this.el.querySelector<HTMLElement>('[data-slot="hotspot-tbody"]')!;
    this.streamMetricsEl = this.el.querySelector<HTMLElement>('[data-slot="stream-metrics"]')!;
    this.statusEl = this.el.querySelector<HTMLElement>('[data-slot="status-text"]')!;
    this.sliceMetaEl = this.el.querySelector<HTMLElement>('[data-slot="slice-meta"]')!;
    this.histMetaEl = this.el.querySelector<HTMLElement>('[data-slot="hist-meta"]')!;
    this.wireframeBtn = this.el.querySelector<HTMLButtonElement>('[data-action="toggle-wireframe"]')!;
    this.streamingBtn = this.el.querySelector<HTMLButtonElement>('[data-action="toggle-streaming"]')!;
  }

  private bindEvents(): void {
    const signal = this.listenerAbort.signal;

    this.unbindBackdropClick = bindBackdropClickGuard(this.el, () => {
      this.close();
    });

    this.el.querySelector('[data-action="close"]')?.addEventListener('click', () => {
      this.close();
    }, { signal });

    this.wireframeBtn.addEventListener('click', () => {
      if (this.destroyed) return;
      this.wireframe3dEnabled = !this.wireframe3dEnabled;
      uisfx.play(this.wireframe3dEnabled ? 'toggle-on' : 'toggle-off');
      this.syncToggleButtons();
      this.pushViewportLodState(null);
      this.opts.onNotify?.(
        this.wireframe3dEnabled ? '3D SVO Brick Wireframe enabled' : '3D SVO Brick Wireframe hidden',
        `${toFiniteNonNegInt(this.manifest?.non_empty_leaf_nodes, 0)} active leaf bricks`,
      );
    }, { signal });

    this.streamingBtn.addEventListener('click', () => {
      this.progressiveStreamingEnabled = !this.progressiveStreamingEnabled;
      uisfx.play(this.progressiveStreamingEnabled ? 'toggle-on' : 'toggle-off');
      this.syncToggleButtons();
      this.pushViewportLodState(null);
    }, { signal });

    this.el.querySelector('[data-action="stream-bricks"]')?.addEventListener('click', () => {
      uisfx.play('click');
      void this.fetchBricksOnly();
    }, { signal });

    this.el.querySelectorAll<HTMLButtonElement>('[data-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const m = btn.dataset.mode;
        uisfx.play('select');
        this.el.querySelectorAll<HTMLButtonElement>('[data-mode]').forEach((b) => {
          const isActive = b === btn;
          b.classList.toggle('active', isActive);
          b.setAttribute('aria-pressed', String(isActive));
        });
        const modeVal = this.el.querySelector('[data-slot="mode-val"]');
        if (m === 'split_compare') {
          this.compareSplit = true;
          this.refinementMode = 'simulation_driven';
          if (modeVal) modeVal.textContent = 'Side-by-Side Comparison';
          if (this.manifest && this.manifest.refinement_mode === 'simulation_driven') {
            this.redrawAllCanvases();
            return;
          }
        } else if (m === 'origin_pinned') {
          this.compareSplit = false;
          this.refinementMode = 'origin_pinned';
          if (modeVal) modeVal.textContent = 'Origin-Pinned Baseline';
        } else {
          this.compareSplit = false;
          this.refinementMode = 'simulation_driven';
          if (modeVal) modeVal.textContent = 'Simulation-Driven';
        }
        void this.fetchManifestAndBricks();
      }, { signal });
    });

    this.el.querySelector<HTMLSelectElement>('[data-input="field"]')?.addEventListener('change', (ev) => {
      const sel = ev.target as HTMLSelectElement;
      this.field = sel.value.trim() || 'nH';
      const valEl = this.el.querySelector('[data-slot="field-val"]');
      if (valEl) valEl.textContent = this.field;
      uisfx.play('select');
      void this.fetchManifestAndBricks();
    }, { signal });

    this.el.querySelectorAll<HTMLButtonElement>('[data-depth]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const d = clampLodDepth(btn.dataset.depth);
        this.maxDepth = d;
        uisfx.play('select');
        this.el.querySelectorAll<HTMLButtonElement>('[data-depth]').forEach((b) => {
          const isActive = clampLodDepth(b.dataset.depth, -1) === d;
          b.classList.toggle('active', isActive);
          b.setAttribute('aria-pressed', String(isActive));
        });
        const eff = 16 * Math.pow(2, d);
        const valEl = this.el.querySelector('[data-slot="depth-val"]');
        if (valEl) valEl.textContent = `L${d} (${eff}³)`;
        void this.fetchManifestAndBricks();
      }, { signal });
    });

    const gradInput = this.el.querySelector<HTMLInputElement>('[data-input="grad"]');
    gradInput?.addEventListener('input', (ev) => {
      const inp = ev.target as HTMLInputElement;
      this.gradThreshold = clampGradThreshold(inp.value);
      const valEl = this.el.querySelector('[data-slot="grad-val"]');
      if (valEl) valEl.textContent = `${this.gradThreshold.toFixed(2)} dex`;
    }, { signal });
    gradInput?.addEventListener('change', () => {
      void this.fetchManifestAndBricks();
    }, { signal });

    this.el.querySelectorAll<HTMLButtonElement>('[data-vram]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.vramBudgetMb = clampVramBudgetMb(btn.dataset.vram);
        uisfx.play('select');
        this.el.querySelectorAll<HTMLButtonElement>('[data-vram]').forEach((b) => {
          const isActive = clampVramBudgetMb(b.dataset.vram, -1) === this.vramBudgetMb;
          b.classList.toggle('active', isActive);
          b.setAttribute('aria-pressed', String(isActive));
        });
        const valEl = this.el.querySelector('[data-slot="vram-val"]');
        if (valEl) valEl.textContent = `${this.vramBudgetMb} MB`;
        if (this.wireframe3dEnabled) {
          this.pushViewportLodState(null);
        }
        void this.fetchBricksOnly();
        this.redrawHistogramCanvas();
      }, { signal });
    });

    const boostInput = this.el.querySelector<HTMLInputElement>('[data-input="boost"]');
    boostInput?.addEventListener('input', (ev) => {
      const inp = ev.target as HTMLInputElement;
      this.sightlineBoost = clampSightlineBoost(inp.value);
      const valEl = this.el.querySelector('[data-slot="boost-val"]');
      if (valEl) valEl.textContent = `${this.sightlineBoost.toFixed(1)}x`;
    }, { signal });
    boostInput?.addEventListener('change', () => {
      if (this.wireframe3dEnabled) {
        this.pushViewportLodState(null);
      }
      void this.fetchBricksOnly();
    }, { signal });

    this.hotspotTbodyEl.addEventListener('click', (ev) => {
      const target = ev.target as { closest?: (sel: string) => Element | null } | null;
      const btn = target?.closest?.('[data-inspect-hotspot]') as HTMLButtonElement | null;
      if (!btn || !this.hotspotTbodyEl.contains(btn)) return;
      const rawNodeId = btn.dataset.inspectHotspot?.trim() ?? '';
      if (!rawNodeId) return;
      const nodeId = Number(rawNodeId);
      if (!Number.isFinite(nodeId)) return;
      const hotspots = Array.isArray(this.manifest?.hotspots) ? this.manifest.hotspots : [];
      const hotspot = hotspots.find((h) => h && h.node_id === nodeId);
      if (!hotspot) return;
      this.selectedHotspotId = hotspot.node_id;
      this.wireframe3dEnabled = true;
      this.syncToggleButtons();
      uisfx.play('select');
      const lodState = this.pushViewportLodState(hotspot);
      this.opts.onInspectHotspot?.(hotspot, lodState);
      this.renderHotspotsTable();
      this.redrawSliceCanvas();
      const label = hotspotLabel(hotspot.classification);
      const depth = toFiniteNonNegInt(hotspot.depth, 0);
      this.opts.onNotify?.(
        `Focused ${label} in 3D`,
        joinInlineParts([`r = ${safeFixed(hotspot.radius_kpc, 1)} kpc`, `L${depth} (dx = ${safeFixed(hotspot.voxel_size_kpc, 2)} kpc)`]),
      );
    }, { signal });
  }

  private syncToggleButtons(): void {
    this.wireframeBtn.classList.toggle('active', this.wireframe3dEnabled);
    this.wireframeBtn.setAttribute('aria-pressed', String(this.wireframe3dEnabled));
    this.streamingBtn.classList.toggle('active', this.progressiveStreamingEnabled);
    this.streamingBtn.setAttribute('aria-pressed', String(this.progressiveStreamingEnabled));
  }

  private buildViewportLodState(focusHotspot: RefinementHotspot | null): AdaptiveLodViewportState {
    const m = this.manifest;
    const validFocus =
      focusHotspot &&
      Array.isArray(focusHotspot.center_kpc) &&
      focusHotspot.center_kpc.length === 3 &&
      focusHotspot.center_kpc.every((v) => typeof v === 'number' && Number.isFinite(v))
        ? {
            node_id: focusHotspot.node_id,
            center_kpc: [
              focusHotspot.center_kpc[0],
              focusHotspot.center_kpc[1],
              focusHotspot.center_kpc[2],
            ] as [number, number, number],
            half_size_kpc: toPositiveFiniteOr(focusHotspot.half_size_kpc, 1.0),
            label: `${hotspotLabel(focusHotspot.classification)} (r = ${safeFixed(focusHotspot.radius_kpc, 1)} kpc)`,
          }
        : null;
    return {
      wireframeEnabled: this.wireframe3dEnabled,
      progressiveStreaming: this.progressiveStreamingEnabled,
      refinementMode: this.refinementMode,
      field: this.field,
      maxDepth: clampLodDepth(this.maxDepth),
      brickSize: toPositiveFiniteOr(m?.brick_size, 16),
      vramBudgetMb: clampVramBudgetMb(this.vramBudgetMb),
      beerLambertStepRefKpc: toPositiveFiniteOr(
        this.bricksPlan?.beer_lambert_step_ref_kpc ?? m?.finest_voxel_kpc,
        1.0,
      ),
      domainCenterKpc: toFiniteTuple3(m?.domain_center_kpc, [0, 0, 0]),
      domainHalfSizeKpc: toPositiveFiniteOr(m?.domain_half_size_kpc, 200),
      bricks: Array.isArray(m?.wireframe_bricks) ? m.wireframe_bricks : [],
      focusHotspot: validFocus,
    };
  }

  private pushViewportLodState(focusHotspot: RefinementHotspot | null): AdaptiveLodViewportState {
    const st = this.buildViewportLodState(focusHotspot);
    if (this.opts.onSyncViewportLod) {
      this.opts.onSyncViewportLod(st);
    } else {
      window.dispatchEvent(new CustomEvent('cgs:set-adaptive-lod', { detail: st }));
    }
    return st;
  }

  isOpen(): boolean {
    return this.openState;
  }

  open(): void {
    if (this.destroyed) return;
    this.openState = true;
    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');
    (this._focusTrap ??= new ModalFocusTrap(this.el, { onEscape: () => this.close() })).activate();
    uisfx.play('popover-open');
    void this.fetchManifestAndBricks();
  }

  private destroyed = false;
  private manifestAbortController: AbortController | null = null;
  private bricksAbortController: AbortController | null = null;

  private abortPendingRequests(): void {
    this.requestSeq += 1;
    this.manifestAbortController?.abort();
    this.manifestAbortController = null;
    this.bricksAbortController?.abort();
    this.bricksAbortController = null;
  }

  close(opts?: { silent?: boolean }): void {
    this.abortPendingRequests();
    this._focusTrap?.deactivate({ restoreFocus: !opts?.silent });
    if (!this.openState) return;
    this.openState = false;
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    if (!opts?.silent) uisfx.play('popover-close');
    this.opts.onClose?.();
  }

  private buildSnapshotQueryBase(): Record<string, unknown> {
    const obj = store.get().activeObject;
    // Same rule as Viewport3D.buildParams: local HDF5 objects use the server's loaded snapshot, so the
    // hotspots share the frame of the 3D view and of the zoom planner.
    const isLocal = Boolean(obj.hdf5Path) || obj.id.startsWith('native-');
    return {
      object_id: isLocal ? null : obj.id,
      scale: obj.scale,
      suite: obj.suite,
      box_size_kpc: obj.boxSize,
      field: this.field,
      refinement_mode: this.refinementMode,
      max_depth: this.maxDepth,
      brick_size: 16,
      grad_threshold: this.gradThreshold,
      vram_budget_mb: this.vramBudgetMb,
      sightline_boost: this.sightlineBoost,
    };
  }

  private async fetchManifestAndBricks(): Promise<void> {
    if (this.destroyed) return;
    this.abortPendingRequests();
    const controller = new AbortController();
    this.manifestAbortController = controller;
    const seq = this.requestSeq;
    this.statusEl.textContent = 'Building SVO octree…';

    try {
      const payload = {
        ...this.buildSnapshotQueryBase(),
        compare_origin_pinned: true,
        slice_axis: 'z',
        slice_res: 80,
      };
      const res = await fetch(`${API_BASE}/api/volume/svo-manifest`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      if (this.destroyed || controller.signal.aborted || seq !== this.requestSeq) return;
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const parsed = (await res.json()) as unknown;
      if (this.destroyed || controller.signal.aborted || seq !== this.requestSeq) return;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('Invalid SVO manifest response');
      }
      const manifest = parsed as SvoManifestResponse;
      this.manifest = manifest;
      if (
        this.selectedHotspotId !== null &&
        (!Array.isArray(manifest.hotspots) || !manifest.hotspots.some((h) => h && h.node_id === this.selectedHotspotId))
      ) {
        this.selectedHotspotId = null;
      }
      this.renderKpis();
      this.renderHotspotsTable();
      this.redrawAllCanvases();
      if (this.wireframe3dEnabled) {
        this.pushViewportLodState(null);
      }
      await this.fetchBricksOnly(seq);
      if (!this.destroyed && !controller.signal.aborted && seq === this.requestSeq) {
        const elapsedText = Number.isFinite(this.manifest.elapsed_ms)
          ? ` (${safeFixed(this.manifest.elapsed_ms, 1)} ms)`
          : '';
        const sourceLabel =
          typeof this.manifest.source_label === 'string' && this.manifest.source_label.trim()
            ? this.manifest.source_label
            : 'SVO Ready';
        this.statusEl.textContent = `${sourceLabel}${elapsedText}`;
      }
    } catch (err) {
      if (this.destroyed || controller.signal.aborted || seq !== this.requestSeq) return;
      const msg = err instanceof Error ? err.message : String(err);
      this.statusEl.textContent = `SVO error: ${msg}`;
    } finally {
      if (this.manifestAbortController === controller) {
        this.manifestAbortController = null;
      }
    }
  }

  private async fetchBricksOnly(expectedSeq?: number): Promise<void> {
    if (this.destroyed) return;
    this.bricksAbortController?.abort();
    const controller = new AbortController();
    this.bricksAbortController = controller;
    const seq = expectedSeq ?? this.requestSeq;
    const st = store.get();
    const boxSize = Number.isFinite(st.activeObject.boxSize) ? st.activeObject.boxSize : 0;
    const hwRaw = this.manifest?.domain_half_size_kpc ?? Math.max(80, boxSize * 0.5);
    const hw = Number.isFinite(hwRaw) && hwRaw > 0 ? hwRaw : 80;
    const impactB = Number.isFinite(st.ray.impactB) ? st.ray.impactB : 0;
    const azimuthDeg = Number.isFinite(st.ray.azimuthDeg) ? st.ray.azimuthDeg : 0;
    const bKpc = impactB * hw * 0.7;
    const azRad = (azimuthDeg * Math.PI) / 180;
    const rayX = bKpc * Math.cos(azRad);
    const rayY = bKpc * Math.sin(azRad);

    const hotspots = Array.isArray(this.manifest?.hotspots) ? this.manifest.hotspots : [];
    const hotspot = hotspots.find((h) => Boolean(h?.is_off_center)) ?? hotspots.find(Boolean);
    const hasCenter =
      hotspot &&
      Array.isArray(hotspot.center_kpc) &&
      Number.isFinite(hotspot.center_kpc[0]) &&
      Number.isFinite(hotspot.center_kpc[1]);
    const camPos: [number, number, number] = hasCenter
      ? [hotspot.center_kpc[0] * 0.65, hotspot.center_kpc[1] * 0.65, hw * 1.35]
      : [hw * 0.25, hw * 0.15, hw * 1.35];

    try {
      const res = await fetch(`${API_BASE}/api/volume/svo-bricks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...this.buildSnapshotQueryBase(),
          max_bricks_returned: 24,
          include_voxels_u8: false,
          camera: {
            position_kpc: camPos,
            forward: [0, 0, -1],
            up: [0, 1, 0],
            fov_y_deg: 36,
            aspect: 1.5,
            near_kpc: 1.0,
            far_kpc: hw * 4.0,
          },
          sightline: {
            origin_kpc: [rayX, rayY, -hw * 1.1],
            direction: [0, 0, 1],
          },
        }),
        signal: controller.signal,
      });
      if (this.destroyed || controller.signal.aborted || seq !== this.requestSeq) return;
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const parsed = (await res.json()) as unknown;
      if (this.destroyed || controller.signal.aborted || seq !== this.requestSeq) return;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('Invalid SVO bricks response');
      }
      this.bricksPlan = parsed as SvoBricksResponse;
      this.renderStreamStrip();
    } catch (err) {
      if (this.destroyed || controller.signal.aborted || seq !== this.requestSeq) return;
      const msg = err instanceof Error ? err.message : String(err);
      this.streamMetricsEl.textContent = `Streaming preview error: ${msg}`;
    } finally {
      if (this.bricksAbortController === controller) {
        this.bricksAbortController = null;
      }
    }
  }

  private renderKpis(): void {
    const m = this.manifest;
    if (!m) return;
    const base = m.origin_pinned_baseline;
    const gainText = base
      ? `${safeFixed(base.off_center_resolution_gain, 1)}x`
      : '1.0x';
    const gainSub = base && Number.isFinite(base.off_center_hotspot_radius_kpc) && base.off_center_hotspot_radius_kpc > 0
      ? `At r = ${safeFixed(base.off_center_hotspot_radius_kpc, 0)} kpc (${safeFixed(base.adaptive_hotspot_dx_kpc, 2)} vs ${safeFixed(base.origin_pinned_hotspot_dx_kpc, 2)} kpc)`
      : 'Uniform vs adaptive resolution';
    const effDim = toPositiveFiniteOr(m.effective_uniform_dim, 16 * Math.pow(2, clampLodDepth(this.maxDepth)));
    const effDimInt = Math.round(effDim);
    const paddedBrickSize = toPositiveFiniteOr(m.padded_brick_size, 18);
    const emptyLeafNodes = toFiniteNonNegInt(m.empty_leaf_nodes, 0);

    this.kpiGridEl.innerHTML = `
      <div class="svo-kpi-card">
        <div class="svo-kpi-label">${formatMathHtml('Finest Voxel $\\Delta x_{\\min}$')}</div>
        <div class="svo-kpi-val">${safeFixed(m.finest_voxel_kpc, 2)} kpc</div>
        <div class="svo-kpi-sub">${formatMathHtml(`Effective $${effDimInt}^3$ grid (${Math.round(paddedBrickSize)}^3 apron)`)}</div>
      </div>
      <div class="svo-kpi-card">
        <div class="svo-kpi-label">Empty-Space Skip &amp; Speedup</div>
        <div class="svo-kpi-val">${safeFixed(m.empty_space_skip_pct, 1)}%</div>
        <div class="svo-kpi-sub">${safeFixed(m.estimated_raymarch_speedup, 1)}x ray-march speedup (${emptyLeafNodes} skipped)</div>
      </div>
      <div class="svo-kpi-card">
        <div class="svo-kpi-label">SVO Brick Atlas VRAM</div>
        <div class="svo-kpi-val">${safeFixed(m.total_bricks_vram_mb, 1)} MB</div>
        <div class="svo-kpi-sub">${safeFixed(m.memory_savings_factor, 1)}x leaner than uniform ${effDimInt}³ (${safeFixed(m.uniform_equiv_vram_mb, 0)} MB)</div>
      </div>
      <div class="svo-kpi-card">
        <div class="svo-kpi-label">Off-Center Resolution Gain</div>
        <div class="svo-kpi-val">${gainText}</div>
        <div class="svo-kpi-sub">${escapeHtml(gainSub)}</div>
      </div>
    `;
  }

  private renderStreamStrip(): void {
    const p = this.bricksPlan;
    if (!p) return;
    const bricks = Array.isArray(p.bricks) ? p.bricks : [];
    const sightlineCount = bricks.filter((b) => Boolean(b?.intersects_sightline)).length;
    this.streamMetricsEl.innerHTML = `
      <span>Frustum Culled: <strong>${safeFixed(p.frustum_cull_pct, 1)}%</strong> (${toFiniteNonNegInt(p.frustum_culled_bricks, 0)}/${toFiniteNonNegInt(p.total_non_empty_bricks, 0)})</span>
      <span class="svo-sep" aria-hidden="true"></span>
      <span>Progressive Queue: <strong>${toFiniteNonNegInt(p.progressive_coarse_count, 0)}</strong> coarse + <strong>${toFiniteNonNegInt(p.fine_leaf_count, 0)}</strong> fine</span>
      <span class="svo-sep" aria-hidden="true"></span>
      <span>Sightline-Boosted: <strong>${sightlineCount}</strong></span>
      <span class="svo-sep" aria-hidden="true"></span>
      <span>Resident VRAM: <strong>${safeFixed(p.resident_vram_mb, 2)} / ${safeFixed(p.vram_budget_mb, 0)} MB</strong> (Evictions: ${toFiniteNonNegInt(p.evicted_count, 0)})</span>
      <span class="svo-sep" aria-hidden="true"></span>
      <span>${formatMathHtml(`Beer-Lambert $\\Delta s_{\\rm ref}$`)}: <strong>${safeFixed(p.beer_lambert_step_ref_kpc, 2)} kpc</strong></span>
    `;
  }

  private renderHotspotsTable(): void {
    const m = this.manifest;
    const hotspots = Array.isArray(m?.hotspots)
      ? m.hotspots.filter((h): h is RefinementHotspot => Boolean(h && typeof h === 'object' && Number.isFinite(h.node_id)))
      : [];
    if (!m || hotspots.length === 0) {
      this.hotspotTbodyEl.innerHTML = `<tr><td colspan="8" style="text-align:center;opacity:0.7;">No refined hotspots detected at current threshold. Lower Gradient Threshold to capture subtle filaments.</td></tr>`;
      return;
    }

    this.hotspotTbodyEl.innerHTML = hotspots
      .map((h, idx) => {
        const tagClass = h.is_off_center ? 'svo-pill-tag off-center' : 'svo-pill-tag';
        const isSel = this.selectedHotspotId === h.node_id;
        const label = hotspotLabel(h.classification);
        return `
          <tr>
            <td class="mono">${idx + 1}</td>
            <td><span class="${tagClass}">${escapeHtml(label)}</span></td>
            <td class="mono">${safeFixed(h.radius_kpc, 1)}</td>
            <td class="mono">L${toFiniteNonNegInt(h.depth, 0)}</td>
            <td class="mono">${safeFixed(h.voxel_size_kpc, 2)}</td>
            <td class="mono">${safeFixed(h.peak_val, 2)}</td>
            <td class="mono">${safeFixed(h.gradient_score, 2)}</td>
            <td>
              <button type="button" class="svo-btn ${isSel ? 'active' : ''}" data-inspect-hotspot="${h.node_id}" style="height:24px;padding:0 9px;font-size:11px;">
                Inspect in 3D
              </button>
            </td>
          </tr>
        `;
      })
      .join('');
  }

  private redrawAllCanvases(): void {
    this.redrawSliceCanvas();
    this.redrawHistogramCanvas();
  }

  private redrawSliceCanvas(): void {
    const m = this.manifest;
    const setup = setupHiDpiCanvas(this.sliceCanvas, 560, 310, 300, 220);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const pal = getCanvasPalette();

    ctx.fillStyle = pal.bg;
    ctx.fillRect(0, 0, w, h);

    if (!m) {
      ctx.fillStyle = pal.muted;
      ctx.font = `12px ${UI_SANS}`;
      ctx.textAlign = 'center';
      ctx.fillText('Building Sparse Voxel Octree slice…', w * 0.5, h * 0.5);
      return;
    }

    const slice = m.midplane_slice;
    const res = slice && Number.isFinite(slice.resolution) ? Math.floor(slice.resolution) : 0;
    if (!slice || res <= 0 || res > 1024 || !Array.isArray(slice.values) || slice.values.length < res * res) {
      ctx.fillStyle = pal.muted;
      ctx.font = `12px ${UI_SANS}`;
      ctx.textAlign = 'center';
      ctx.fillText('Midplane slice unavailable', w * 0.5, h * 0.5);
      return;
    }
    const padL = 44;
    const padR = 54;
    const padT = 22;
    const padB = 34;
    const plotSide = Math.max(120, Math.min(w - padL - padR, h - padT - padB));
    const px0 = Math.round((w - padR - plotSide + padL) * 0.5);
    const py0 = Math.round(padT + (h - padT - padB - plotSide) * 0.5);

    // 1. Render midplane density heatmap via offscreen ImageData
    const off = document.createElement('canvas');
    off.width = res;
    off.height = res;
    const octx = off.getContext('2d');
    if (!octx) return;
    const img = octx.createImageData(res, res);
    const cvd = store.get().colorblindSafe;
    const minVal = Number.isFinite(slice.min_val) ? slice.min_val : 0;
    const maxVal = Number.isFinite(slice.max_val) ? slice.max_val : minVal + 1;
    const span = Math.max(1e-4, maxVal - minVal);

    for (let row = 0; row < res; row++) {
      // Flip Y so +Y is upward
      const srcRow = res - 1 - row;
      for (let col = 0; col < res; col++) {
        const val = slice.values[srcRow * res + col];
        const t = (val - minVal) / span;
        const [r, g, b] = !Number.isFinite(val) || val < minVal - 0.1
          ? (pal.isLight ? [232, 236, 244] : [9, 13, 22])
          : sampleThermalRgb(t, cvd);
        const idx = (row * res + col) * 4;
        img.data[idx] = r;
        img.data[idx + 1] = g;
        img.data[idx + 2] = b;
        img.data[idx + 3] = 255;
      }
    }
    octx.putImageData(img, 0, 0);
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(off, px0, py0, plotSide, plotSide);

    // 2. Overlay Octree Leaf Brick Wireframes (or Split Compare: Left = Simulation-Driven, Right = Origin-Pinned)
    const drawBoxes = (boxes: SliceBrickBox[], clipX0: number, clipW: number) => {
      if (!Array.isArray(boxes)) return;
      ctx.save();
      ctx.beginPath();
      ctx.rect(clipX0, py0, clipW, plotSide);
      ctx.clip();

      for (const bx of boxes) {
        if (!bx) continue;
        if (
          !Number.isFinite(bx.u0) ||
          !Number.isFinite(bx.v0) ||
          !Number.isFinite(bx.u1) ||
          !Number.isFinite(bx.v1)
        ) {
          continue;
        }
        const x = px0 + bx.u0 * plotSide;
        const y = py0 + (1 - bx.v1) * plotSide;
        const bw = (bx.u1 - bx.u0) * plotSide;
        const bh = (bx.v1 - bx.v0) * plotSide;

        if (bx.empty) {
          ctx.strokeStyle = pal.isLight ? 'rgba(71, 85, 105, 0.22)' : 'rgba(148, 163, 184, 0.16)';
          ctx.lineWidth = 0.65;
          ctx.setLineDash([3, 3]);
          ctx.strokeRect(x, y, bw, bh);
          ctx.setLineDash([]);
        } else {
          const dColor = depthColor(pal.depthColors, bx.depth);
          ctx.strokeStyle = dColor;
          ctx.lineWidth = bx.is_hotspot ? 1.8 : bx.depth >= 3 ? 1.15 : 0.85;
          ctx.globalAlpha = bx.is_hotspot ? 0.96 : 0.72;
          ctx.strokeRect(x + 0.5, y + 0.5, Math.max(1, bw - 1), Math.max(1, bh - 1));
          ctx.globalAlpha = 1;
        }
      }
      ctx.restore();
    };

    if (this.compareSplit && m.origin_pinned_baseline) {
      const midX = px0 + plotSide * 0.5;
      drawBoxes(slice.bricks, px0, plotSide * 0.5);
      drawBoxes(m.origin_pinned_baseline.slice_bricks, midX, plotSide * 0.5);

      // Split divider line + labels
      ctx.strokeStyle = '#fbbf24';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(midX, py0);
      ctx.lineTo(midX, py0 + plotSide);
      ctx.stroke();

      ctx.font = `600 10.5px ${UI_SANS}`;
      ctx.fillStyle = 'rgba(9, 13, 22, 0.78)';
      ctx.fillRect(px0 + 6, py0 + 6, 122, 18);
      ctx.fillRect(midX + 6, py0 + 6, 108, 18);
      ctx.fillStyle = '#f8fafc';
      ctx.textAlign = 'left';
      ctx.fillText('Simulation-Driven', px0 + 11, py0 + 18);
      ctx.fillText('Origin-Pinned', midX + 11, py0 + 18);
    } else {
      drawBoxes(slice.bricks, px0, plotSide);
    }

    // 3. Draw hotspot reticles
    const hw = Number.isFinite(m.domain_half_size_kpc) && m.domain_half_size_kpc > 0 ? m.domain_half_size_kpc : 0;
    const c = toFiniteTuple3(m.domain_center_kpc, [0, 0, 0]);
    const hotspots = Array.isArray(m.hotspots) ? m.hotspots : [];
    if (hw > 0) {
      for (let i = 0; i < Math.min(5, hotspots.length); i++) {
        const hs = hotspots[i];
        if (!hs || !Array.isArray(hs.center_kpc) || hs.center_kpc.length < 2) continue;
        const u = ((hs.center_kpc[0] - c[0]) + hw) / (2 * hw);
        const v = ((hs.center_kpc[1] - c[1]) + hw) / (2 * hw);
        if (!Number.isFinite(u) || !Number.isFinite(v)) continue;
        const hx = px0 + u * plotSide;
        const hy = py0 + (1 - v) * plotSide;
        const isSelected = this.selectedHotspotId === hs.node_id;

        ctx.strokeStyle = isSelected ? '#ffffff' : hs.is_off_center ? '#fb7185' : '#fbbf24';
        ctx.lineWidth = isSelected ? 2.2 : 1.4;
        ctx.beginPath();
        ctx.arc(hx, hy, isSelected ? 8 : 5.5, 0, Math.PI * 2);
        ctx.stroke();

        ctx.font = `700 10px ${UI_MONO}`;
        ctx.fillStyle = isSelected ? '#ffffff' : hs.is_off_center ? '#fda4af' : '#fde68a';
        ctx.textAlign = 'left';
        ctx.fillText(`H${i + 1}`, hx + 7, hy - 5);
      }
    }

    // 4. Border, axes, and colorbar
    ctx.strokeStyle = pal.axis;
    ctx.lineWidth = 1;
    ctx.strokeRect(px0, py0, plotSide, plotSide);

    ctx.fillStyle = pal.muted;
    ctx.font = `10.5px ${UI_MONO}`;
    ctx.textAlign = 'center';
    ctx.fillText(`-${safeFixed(hw, 0)}`, px0, py0 + plotSide + 14);
    ctx.fillText('0', px0 + plotSide * 0.5, py0 + plotSide + 14);
    ctx.fillText(`+${safeFixed(hw, 0)}`, px0 + plotSide, py0 + plotSide + 14);
    drawMathText(ctx, 'x [kpc]', px0 + plotSide * 0.5, py0 + plotSide + 28, {
      color: pal.text,
      size: 11,
      align: 'center',
    });

    ctx.save();
    ctx.translate(px0 - 26, py0 + plotSide * 0.5);
    ctx.rotate(-Math.PI / 2);
    drawMathText(ctx, 'y [kpc]', 0, 0, { color: pal.text, size: 11, align: 'center' });
    ctx.restore();

    // Vertical colorbar
    const cbX = px0 + plotSide + 12;
    const cbW = 10;
    for (let j = 0; j < plotSide; j++) {
      const t = 1 - j / Math.max(1, plotSide - 1);
      const [r, g, b] = sampleThermalRgb(t, cvd);
      ctx.fillStyle = `rgb(${r},${g},${b})`;
      ctx.fillRect(cbX, py0 + j, cbW, 1.5);
    }
    ctx.strokeStyle = pal.axis;
    ctx.strokeRect(cbX, py0, cbW, plotSide);
    ctx.fillStyle = pal.muted;
    ctx.font = `10px ${UI_MONO}`;
    ctx.textAlign = 'left';
    ctx.fillText(safeFixed(maxVal, 1), cbX + cbW + 4, py0 + 8);
    ctx.fillText(safeFixed(minVal, 1), cbX + cbW + 4, py0 + plotSide);

    // Depth legend at top
    ctx.font = `600 10px ${UI_MONO}`;
    let lx = px0;
    const maxLegendDepth = Number.isFinite(m.max_depth)
      ? Math.min(pal.depthColors.length - 1, Math.max(0, Math.floor(m.max_depth)))
      : 0;
    for (let d = 0; d <= maxLegendDepth; d++) {
      ctx.fillStyle = pal.depthColors[d];
      ctx.fillRect(lx, 6, 8, 8);
      ctx.fillStyle = pal.muted;
      ctx.textAlign = 'left';
      ctx.fillText(`L${d}`, lx + 11, 13.5);
      lx += 34;
    }

    setInlineParts(this.sliceMetaEl, [
      `${toFiniteNonNegInt(m.non_empty_leaf_nodes, 0)} active bricks`,
      `${toFiniteNonNegInt(m.empty_leaf_nodes, 0)} empty skipped`,
    ]);
  }

  private redrawHistogramCanvas(): void {
    const m = this.manifest;
    const setup = setupHiDpiCanvas(this.histCanvas, 480, 310, 300, 220);
    if (!setup) return;
    const { ctx, w, h } = setup;
    const pal = getCanvasPalette();

    ctx.fillStyle = pal.bg;
    ctx.fillRect(0, 0, w, h);

    if (!m) {
      ctx.fillStyle = pal.muted;
      ctx.font = `12px ${UI_SANS}`;
      ctx.textAlign = 'center';
      ctx.fillText('Awaiting octree histogram…', w * 0.5, h * 0.5);
      return;
    }

    // Top 40%: Octree Depth Level Histogram (Active vs Empty-Skipped Leaves)
    const padL = 44;
    const padR = 16;
    const topY0 = 24;
    const topH = Math.round(h * 0.38);
    const plotW = w - padL - padR;

    ctx.fillStyle = pal.plotBg;
    ctx.fillRect(padL, topY0, plotW, topH);
    ctx.strokeStyle = pal.grid;
    ctx.strokeRect(padL, topY0, plotW, topH);

    const levels = Array.isArray(m.level_histogram) ? m.level_histogram : [];
    const safeCount = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);
    const maxCount = Math.max(
      1,
      ...levels.map((l) => (l ? safeCount(l.non_empty_leaves) + safeCount(l.empty_leaves) : 0)),
    );

    // Gridlines
    ctx.font = `10px ${UI_MONO}`;
    for (let g = 0; g <= 3; g++) {
      const frac = g / 3;
      const gy = topY0 + topH * (1 - frac);
      ctx.strokeStyle = pal.grid;
      ctx.beginPath();
      ctx.moveTo(padL, gy);
      ctx.lineTo(padL + plotW, gy);
      ctx.stroke();
      ctx.fillStyle = pal.muted;
      ctx.textAlign = 'right';
      ctx.fillText(String(Math.round(maxCount * frac)), padL - 6, gy + 3);
    }

    const slotW = plotW / Math.max(1, levels.length);
    const barW = Math.min(44, slotW * 0.58);

    levels.forEach((lvl, i) => {
      if (!lvl) return;
      const cx = padL + (i + 0.5) * slotW;
      const x = cx - barW * 0.5;
      const activeCount = safeCount(lvl.non_empty_leaves);
      const emptyCount = safeCount(lvl.empty_leaves);
      const activeH = (activeCount / maxCount) * (topH - 8);
      const emptyH = (emptyCount / maxCount) * (topH - 8);

      const activeY = topY0 + topH - activeH;
      const emptyY = activeY - emptyH;

      // Active bricks bar
      ctx.fillStyle = depthColor(pal.depthColors, lvl.depth);
      ctx.fillRect(x, activeY, barW, activeH);

      // Empty skipped bricks stacked on top
      if (emptyH > 0.5) {
        ctx.fillStyle = pal.emptyBar;
        ctx.fillRect(x, emptyY, barW, emptyH);
        ctx.strokeStyle = pal.axis;
        ctx.lineWidth = 0.6;
        ctx.strokeRect(x, emptyY, barW, emptyH);
      }

      // Count label
      const tot = activeCount + emptyCount;
      if (tot > 0) {
        ctx.fillStyle = pal.text;
        ctx.font = `600 10px ${UI_MONO}`;
        ctx.textAlign = 'center';
        ctx.fillText(`${activeCount}`, cx, Math.max(topY0 + 10, emptyY - 3));
      }

      // Level + voxel size label
      const safeLvlDepth = Number.isFinite(lvl.depth) ? Math.floor(lvl.depth) : 0;
      ctx.fillStyle = pal.text;
      ctx.font = `600 10.5px ${UI_MONO}`;
      ctx.textAlign = 'center';
      ctx.fillText(`L${safeLvlDepth}`, cx, topY0 + topH + 13);
      ctx.fillStyle = pal.muted;
      ctx.font = `9.5px ${UI_MONO}`;
      ctx.fillText(`${safeFixed(lvl.voxel_size_kpc, 1)} kpc`, cx, topY0 + topH + 24);
    });

    ctx.fillStyle = pal.text;
    ctx.font = `600 11px ${UI_SANS}`;
    ctx.textAlign = 'left';
    ctx.fillText('Active Leaf Bricks (colored) + Empty-Skipped Leaves (hatched)', padL, 14);

    // Bottom 36%: Log-Scale VRAM Comparison (SVO Atlas vs Budget vs Uniform 512^3 vs Uniform 1024^3)
    const botY0 = topY0 + topH + 54;
    const botH = Math.max(76, h - botY0 - 10);

    ctx.fillStyle = pal.text;
    ctx.font = `600 11px ${UI_SANS}`;
    ctx.textAlign = 'left';
    ctx.fillText('GPU VRAM Footprint Comparison (Log Scale, MB)', padL, botY0 - 6);

    const svoMb = Number.isFinite(m.total_bricks_vram_mb) ? Math.max(0.1, m.total_bricks_vram_mb) : 0.1;
    const budgetMb = Math.max(1, clampVramBudgetMb(this.vramBudgetMb));
    const u512 = Number.isFinite(m.uniform_512_vram_mb) && m.uniform_512_vram_mb > 0 ? m.uniform_512_vram_mb : 0.1;
    const u1024 = Number.isFinite(m.uniform_1024_vram_mb) && m.uniform_1024_vram_mb > 0 ? m.uniform_1024_vram_mb : 0.1;

    const bars: Array<{ label: string; mb: number; color: string }> = [
      { label: 'SVO Atlas', mb: svoMb, color: pal.emerald },
      { label: 'VRAM Cap', mb: budgetMb, color: pal.gold },
      { label: 'Uniform 512³', mb: u512, color: pal.blue },
      { label: 'Uniform 1024³', mb: u1024, color: pal.coral },
    ];

    const logMin = -1; // 0.1 MB
    const u1024Cap = Math.min(u1024, 1e12);
    const logMax = Math.log10(Math.max(4096, u1024Cap * 1.4));
    const logSpan = logMax - logMin;
    const rowH = botH / bars.length;
    const labelW = 92;
    const barAreaW = Math.max(80, w - padL - labelW - 64);

    bars.forEach((b, idx) => {
      const y = botY0 + idx * rowH + 3;
      const bh = Math.max(10, rowH - 8);
      const rawFrac =
        Number.isFinite(logSpan) && logSpan > 0
          ? (Math.log10(Math.max(0.1, b.mb)) - logMin) / logSpan
          : 0.03;
      const frac = Number.isFinite(rawFrac) ? Math.max(0.03, Math.min(1, rawFrac)) : 0.03;

      ctx.fillStyle = pal.muted;
      ctx.font = `600 10.5px ${UI_MONO}`;
      ctx.textAlign = 'right';
      ctx.fillText(b.label, padL + labelW - 8, y + bh * 0.72);

      ctx.fillStyle = pal.plotBg;
      ctx.fillRect(padL + labelW, y, barAreaW, bh);

      ctx.fillStyle = b.color;
      ctx.fillRect(padL + labelW, y, barAreaW * frac, bh);

      ctx.fillStyle = pal.text;
      ctx.font = `600 10.5px ${UI_MONO}`;
      ctx.textAlign = 'left';
      const mbLabel = b.mb >= 1000 ? `${safeFixed(b.mb / 1024, 1)} GB` : `${safeFixed(b.mb, 1)} MB`;
      ctx.fillText(mbLabel, padL + labelW + barAreaW * frac + 6, y + bh * 0.72);
    });

    const effDim = Math.round(
      toPositiveFiniteOr(m.effective_uniform_dim, 16 * Math.pow(2, clampLodDepth(this.maxDepth))),
    );
    this.histMetaEl.textContent = `${safeFixed(m.memory_savings_factor, 1)}x savings vs uniform ${effDim}³`;
  }

  dispose(): void {
    this.destroy();
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.close({ silent: true });
    this.abortPendingRequests();
    this.listenerAbort.abort();
    this.unbindBackdropClick?.();
    this.unbindBackdropClick = null;
    this._focusTrap?.destroy();
    this._focusTrap = null;
    this.unsubStore?.();
    this.unsubStore = null;
    this.el.remove();
  }
}
