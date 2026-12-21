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

const MAX_RAW_FIELD_CHARS = 4096;
const MIN_DPR = 0.1;
const MAX_DPR = 16;
const DECIMAL_NUMBER_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;

function replaceControlRunsWithSpace(text: string): string {
  let out = '';
  let inControl = false;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) {
      if (!inControl) {
        out += ' ';
        inControl = true;
      }
    } else {
      out += text[i];
      inControl = false;
    }
  }
  return out;
}

function sliceSafe(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  let end = maxLen;
  if (end > 0) {
    const lastCode = text.charCodeAt(end - 1);
    if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
      end -= 1;
    }
  }
  return text.slice(0, end);
}

const clean = (v: unknown, max: number): string => {
  if (typeof v !== 'string' || !Number.isFinite(max) || max <= 0) return '';
  const trimmed = v.trim();
  if (!trimmed) return '';
  const bounded = sliceSafe(trimmed, MAX_RAW_FIELD_CHARS);
  const collapsed = replaceControlRunsWithSpace(bounded).replace(/\s+/g, ' ').trim();
  return sliceSafe(collapsed, Math.floor(max)).trimEnd();
};

const parseDpr = (v: unknown): number => {
  let n = NaN;
  if (typeof v === 'number') {
    n = v;
  } else if (typeof v === 'string') {
    const trimmed = v.trim();
    if (trimmed.length > 0 && trimmed.length <= 32 && DECIMAL_NUMBER_RE.test(trimmed)) {
      n = Number(trimmed);
    }
  }
  return Number.isFinite(n) && n >= MIN_DPR && n <= MAX_DPR ? n : 1;
};

export function setGpuTierInfo(msg: Record<string, unknown>): void {
  if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return;
  const rawTier = msg.tier;
  const tier = typeof rawTier === 'string' ? rawTier.trim() : '';
  if (tier !== 'low' && tier !== 'mid' && tier !== 'high') return;
  info = {
    tier,
    why: clean(msg.why, 80),
    renderer: clean(msg.renderer, 120),
    dpr: parseDpr(msg.dpr),
  };
}

export function gpuTierText(): string | undefined {
  if (!info) return undefined;
  return `${info.tier} (${info.why || 'no reason given'}); GPU "${info.renderer || 'unknown'}"; pixel ratio ${info.dpr}`;
}

export function resetGpuTierInfo(): void {
  info = null;
}
