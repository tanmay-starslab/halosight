/**
 * The 3D viewer's device tier, as the viewer reports it (message `cgs:gpu-tier`), for Copy Diagnostics.
 * The tier, the GPU name Safari or WKWebView gives ("Apple GPU" on every Apple device), the pixel ratio and the reason.
 */
export interface GpuTierInfo {
  tier: string;
  why: string;
  renderer: string;
  dpr: number;
}

let info: GpuTierInfo | null = null;

const clean = (v: unknown, max: number): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');

export function setGpuTierInfo(msg: Record<string, unknown>): void {
  const tier = clean(msg.tier, 8);
  if (tier !== 'low' && tier !== 'mid' && tier !== 'high') return;
  const dpr = Number(msg.dpr);
  info = { tier, why: clean(msg.why, 80), renderer: clean(msg.renderer, 120), dpr: Number.isFinite(dpr) && dpr > 0 ? dpr : 1 };
}

export function gpuTierText(): string | undefined {
  if (!info) return undefined;
  return `${info.tier} (${info.why || 'no reason given'}); GPU "${info.renderer || 'unknown'}"; pixel ratio ${info.dpr}`;
}

export function resetGpuTierInfo(): void {
  info = null;
}
