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

/** What the 3D frame says about WebGPU (message `cgs:webgpu-state`). The frame, not the app window, runs the overlay. */
interface WebGpuInfo {
  api: boolean;
  secureContext: boolean;
  /** Empty when the browser gives no adapter. */
  adapter: string;
  fallback: boolean;
  overlay: 'on' | 'off' | 'lost';
}

let webGpu: WebGpuInfo | null = null;
let governor: (() => { deviceTier: string; backend: string }) | null = null;

export function setWebGpuInfo(msg: Record<string, unknown>): void {
  if (!msg || typeof msg !== 'object' || typeof msg.api !== 'boolean') return;
  webGpu = {
    api: msg.api,
    secureContext: msg.secureContext === true,
    adapter: clean(msg.adapter, 80),
    fallback: msg.fallback === true,
    overlay: msg.overlay === 'on' || msg.overlay === 'lost' ? msg.overlay : 'off',
  };
}

/** The frame-rate governor of the live 3D view, read when the text is made so it is never stale. */
export function setGovernorSource(source: () => { deviceTier: string; backend: string }): void {
  governor = source;
}

export function webGpuText(): string | undefined {
  if (!webGpu) return undefined;
  const parts = webGpu.api
    ? ['api yes', `adapter ${webGpu.adapter || 'none'}`, `fallback adapter ${webGpu.fallback ? 'yes' : 'no'}`]
    : [webGpu.secureContext ? 'api no' : 'api no (not a secure context)'];
  parts.push(`overlay ${webGpu.overlay}`);
  if (governor) {
    const g = governor();
    parts.push(`governor ${g.deviceTier}/${g.backend}`);
  }
  return parts.join('; ');
}

export function resetGpuTierInfo(): void {
  info = null;
  webGpu = null;
  governor = null;
}
