/**
 * Render info: what the 3D view really runs on, for Help, Copy Diagnostics and the Render info readout.
 * The 3D page (portals/cgm/js/viewer3d.js getRenderInfo) answers a request with GL strings, decode paths and
 * the governor state; this module asks, caches nothing, and formats the answer as plain lines.
 */
import { getRenderQuality } from './renderQuality';

export interface IframeRenderInfo {
  mode?: string;
  tier?: string;
  pr?: number;
  dpr?: number;
  canvas?: [number, number];
  governor?: { name?: string; index?: number; moving?: boolean; estFps?: number };
  spv?: { exact: number; moving: number } | null;
  bound?: { gas: string[]; stars: string[] };
  decode?: Record<string, string>;
  inexact?: number;
  gl?: { renderer?: string; vendor?: string; unmasked?: boolean; version?: string; max3d?: number };
  offscreen?: { canvas?: boolean; webgl2?: boolean | null; workerWebgl2?: boolean | null };
  premultiply?: { gl?: boolean | null; canvas2d?: boolean | null; error?: string };
}

export interface HostRenderInfo {
  quality: string;
  tier: string;
  targetFps: number;
  dpr: number;
}

export type RenderInfoSource = () => Promise<{ host: HostRenderInfo; info: IframeRenderInfo | null }>;
let source: RenderInfoSource | null = null;

/** Viewport3D registers (and clears) the function that asks the 3D page. */
export function setRenderInfoSource(fn: RenderInfoSource | null): void {
  source = fn;
}

export const DECODE_LABELS: Record<string, string> = {
  gz: 'gz exact',
  'webp-worker-gl': 'webp via worker GL',
  'webp-main-gl': 'webp via main-thread GL',
  'webp-worker-2d': 'webp via 2D canvas in worker',
  'webp-main-2d': 'webp via 2D canvas on main thread',
  'canvas2d-inexact': '2D canvas inexact',
  pack: 'local pack',
};

const yn = (v: boolean | null | undefined): string => (v === true ? 'yes' : v === false ? 'no' : 'unknown');
const rgb = (v: boolean | null | undefined): string => (v === true ? 'RGB kept' : v === false ? 'RGB lost' : 'not run');

export function renderInfoLines(host: HostRenderInfo, info: IframeRenderInfo | null): string[] {
  const lines = [
    `Render quality: ${host.quality}`,
    `Device tier: ${host.tier}, target ${host.targetFps} fps`,
    `Device pixel ratio: ${host.dpr}`,
  ];
  if (!info) return [...lines, '3D view: not open yet or no render info from this scale'];
  const g = info.gl ?? {};
  const decode = Object.entries(info.decode ?? {}).sort(([a], [b]) => a.localeCompare(b));
  const level = (k: string) => k.split('|').filter(Boolean).join(' ');
  return [
    ...lines,
    `3D tier: ${info.tier ?? 'none'}, mode ${info.mode ?? 'unknown'}`,
    `Governor: ${info.governor?.name ?? 'unknown'}${info.governor?.moving ? ', moving' : ', settled'}`,
    `GL renderer: ${g.renderer || 'unknown'}${g.unmasked === false ? ' (masked)' : ''}`,
    `GL vendor: ${g.vendor || 'unknown'}`,
    `WebGL: ${g.version || 'unknown'}, max 3D texture ${g.max3d ?? 0}`,
    `Render pixel ratio: ${info.pr ?? '?'}, canvas ${info.canvas ? `${info.canvas[0]} by ${info.canvas[1]}` : '?'}`,
    `Samples per voxel: settled ${info.spv?.exact ?? '?'}, moving ${info.spv?.moving ?? '?'}`,
    `Bound gas levels: ${info.bound?.gas.join(' ') || 'none'}`,
    `Bound star levels: ${info.bound?.stars.join(' ') || 'none'}`,
    ...decode.slice(0, 12).map(([k, p]) => `Decode ${level(k)}: ${DECODE_LABELS[p] ?? p}`),
    `Inexact decodes: ${info.inexact ?? 0}`,
    `OffscreenCanvas: ${yn(info.offscreen?.canvas)}, WebGL2 on main ${yn(info.offscreen?.webgl2)}, in worker ${yn(info.offscreen?.workerWebgl2)}`,
    `WebP alpha 0 test: GL ${rgb(info.premultiply?.gl)}, 2D canvas ${rgb(info.premultiply?.canvas2d)}${info.premultiply?.error ? `, error ${info.premultiply.error}` : ''}`,
  ];
}

/** The lines for the 3D view that is open now; just the saved quality when none is. */
export async function collectRenderLines(): Promise<string[]> {
  try {
    if (source) {
      const { host, info } = await source();
      return renderInfoLines(host, info);
    }
  } catch {
    // fall through to the short form
  }
  return [`Render quality: ${getRenderQuality()}`, '3D view: not open'];
}
