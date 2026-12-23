/**
 * In-app "Report a problem" / "Send feedback".
 *
 * Builds a pre-filled GitHub issue-form URL and opens it in the browser (system browser on desktop).
 * Nothing is sent by the app: the user reviews the form on GitHub and presses Submit there.
 * Only the diagnostics listed in `Diagnostics` are included; paths, tokens, credentials, and user names are scrubbed.
 */
import { getDesktopOsVersion, openExternalHttpsUrl, isTauriRuntime } from '../api/coreClient';
import { gpuTierText, webGpuText } from './gpuTierInfo';
import { APP_VERSION } from '../data/catalog';
import { store } from '../state/store';
import { getLastErrorToast } from './feedbackToastLog';

export const FEEDBACK_REPO_URL = 'https://github.com/tanmay-starslab/halosight';
/** GitHub rejects very long URLs (about 8 KB); stay well below. */
export const FEEDBACK_MAX_URL_LENGTH = 6000;
export const FEEDBACK_TRUNCATION_NOTE = '[diagnostics truncated, use Copy diagnostics in the Help menu]';

const MAX_SCRUB_INPUT_CHARS = 16_384;
const MAX_SCRUB_LOOKAHEAD_CHARS = 512;
const MAX_FIELD_CHARS = 8_192;
const MAX_VERSION_CHARS = 128;
const MAX_LAST_ERROR_CHARS = 300;
const MAX_DIAGNOSTICS_TEXT_CHARS = 16_384;
const MAX_REPO_URL_CHARS = 512;
const MAX_UA_CHARS = 512;
const MAX_SERIALIZE_DEPTH = 4;
const MAX_SERIALIZE_ITEMS = 32;
const MAX_SERIALIZE_CHARS = 4_096;

const PEM_PRIVATE_KEY_RE =
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g;
const COOKIE_QUOTED_KEY_RE =
  /(\\"|["'])(?<![A-Za-z0-9])(set-cookie|cookie)\1\s*([:=])\s*(?:<redacted>(?=$|[\s&,;}\])"'])|\\"(?:[^"\\]|\\\\|\\(?!"))*(?:\\"|$)|"(?:[^"\\]|\\.)*(?:"|$)|'(?:[^'\\]|\\.)*(?:'|$)|[^\s,}\]]+)/gi;
const COOKIE_HEADER_RE =
  /(?<![A-Za-z0-9])(set-cookie|cookie)\s*(:)\s*(?:<redacted>(?=$|[\r\n])|(?:\\"(?:[^"\\]|\\\\|\\(?!"))*\\"|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')(?=\s*(?:[,}\]]|$))|[^\r\n]*)/gi;
const AUTH_QUOTED_KEY_RE =
  /(\\"|["'])(?<![A-Za-z0-9])(proxy-authorization|authorization)\1\s*([:=])\s*(?:<redacted>(?=$|[\s&,;}\])"'])|\\"(?:[^"\\]|\\\\|\\(?!"))*(?:\\"|$)|"(?:[^"\\]|\\.)*(?:"|$)|'(?:[^'\\]|\\.)*(?:'|$)|[^\s,}\]]+)/gi;
const AUTH_HEADER_RE =
  /(?<![A-Za-z0-9])(proxy-authorization|authorization)\s*(:)\s*(?:<redacted>(?=$|[\r\n])|(?:\\"(?:[^"\\]|\\\\|\\(?!"))*\\"|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')(?=\s*(?:[,}\]]|$))|[^\r\n]*)/gi;
const SECRET_QUOTED_KEY_RE =
  /(\\"|["'])(?<![A-Za-z0-9])(x-tng-api-key|authorization|proxy-authorization|set-cookie|cookie|passwd|pwd|password|client[_-]?secret|live[_-]?token|session[_-]?token|auth[_-]?token|bearer[_-]?token|access[_-]?token|refresh[_-]?token|id[_-]?token|code[_-]?verifier|private[_-]?key|api[_-]?key|access[_-]?key|secret[_-]?key|auth[_-]?key|secret|token)\1\s*([:=])\s*(?:<redacted>(?=$|[\s&,;}\])"'])|\\"(?:[^"\\]|\\\\|\\(?!"))*(?:\\"|$)|"(?:[^"\\]|\\.)*(?:"|$)|'(?:[^'\\]|\\.)*(?:'|$)|[^\s,}\]]+)/gi;
const SECRET_KV_RE =
  /(?<![A-Za-z0-9])(x-tng-api-key|authorization|proxy-authorization|set-cookie|cookie|passwd|pwd|password|client[_-]?secret|live[_-]?token|session[_-]?token|auth[_-]?token|bearer[_-]?token|access[_-]?token|refresh[_-]?token|id[_-]?token|code[_-]?verifier|private[_-]?key|api[_-]?key|access[_-]?key|secret[_-]?key|auth[_-]?key|secret|token)\s*([:=])\s*(?:<redacted>(?=$|[\s&,;}\])"'])|\\"(?:[^"\\]|\\\\|\\(?!"))*(?:\\"|$)|"(?:[^"\\]|\\.)*(?:"|$)|'(?:[^'\\]|\\.)*(?:'|$)|(?:(?:bearer|basic|token|api[_-]?key|key|oauth)\s+)?[^\s&"']+)/gi;
const SECRET_PARAM_RE =
  /(?:(?<![A-Za-z0-9])|(?<=%(?:3[Ff]|26|3[Bb]|20|22|27)))(x-tng-api-key|live[_-]?token|session[_-]?token|auth[_-]?token|bearer[_-]?token|access[_-]?token|refresh[_-]?token|id[_-]?token|client[_-]?secret|api[_-]?key|code[_-]?verifier|password|passwd|pwd|secret|token|key|auth)(=|%3[Dd])(?:<redacted>(?=$|[\s&,;}\])"'])|\\"(?:[^"\\]|\\\\|\\(?!"))*(?:\\"|$)|"(?:[^"\\]|\\.)*(?:"|$)|'(?:[^'\\]|\\.)*(?:'|$)|(?:(?!%(?:26|20|22|27))[^\s&"'])+)/gi;
const AUTH_SCHEME_RE = /(?<![A-Za-z0-9])(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{6,}/gi;
const TOKEN_LITERAL_RE =
  /(?<![A-Za-z0-9])(?:eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}|(?:gh[pousr]|github_pat|sk|pk_(?:live|test)|sk_(?:live|test)|hf|npm)_[A-Za-z0-9_-]{12,}|(?:glpat|sk|pypi|xox[baprs])-[A-Za-z0-9_-]{10,}|AIza[0-9A-Za-z_-]{16,}|(?:AKIA|ASIA)[0-9A-Z]{16})(?![A-Za-z0-9_-])/g;
const URL_USERINFO_RE = /(?<![A-Za-z0-9+.-])([a-z][a-z0-9+.-]*:\/\/)[^\s/@?#]+@/gi;
const PARTIAL_PLACEHOLDERS = ['<redacted>', '<token>', '<path>'] as const;

export type FeedbackKind = 'bug' | 'feedback';

export const FEEDBACK_KINDS: Record<FeedbackKind, { template: string; titlePrefix: string }> = {
  bug: { template: 'bug_report.yml', titlePrefix: '[Bug] ' },
  feedback: { template: 'feedback.yml', titlePrefix: '[Feedback] ' },
};

export interface Diagnostics {
  version: string;
  build?: string;
  engine: 'desktop' | 'local server' | 'browser';
  os: string;
  browser: string;
  scale: string;
  suite: string;
  objectId: string;
  view: string;
  /** 3D tier, GPU name, pixel ratio and why, as reported by the viewer (absent until a 3D view has loaded) */
  gpuTier?: string;
  /** WebGPU API, adapter, overlay state and governor choice of the 3D view (absent until it has loaded) */
  webgpu?: string;
  lastError?: string;
}

function sliceSafe(text: string, maxLen: number): string {
  if (maxLen <= 0) return '';
  if (text.length <= maxLen) return text;
  let end = maxLen;
  if (end > 0) {
    const lastCode = text.charCodeAt(end - 1);
    if (lastCode >= 0xd800 && lastCode <= 0xdbff) end -= 1;
  }
  return text.slice(0, end);
}

function trimPartialPlaceholder(text: string): string {
  const idx = text.lastIndexOf('<');
  if (idx === -1) return text;
  const tail = text.slice(idx);
  if (tail.includes('>')) return text;
  for (const tag of PARTIAL_PLACEHOLDERS) {
    if (tail.length < tag.length && tag.startsWith(tail)) {
      return text.slice(0, idx);
    }
  }
  return text;
}

function stripUnsafeControlChars(text: string, allowNewlineAndTab: boolean): string {
  let out = '';
  let inCollapsed = false;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (allowNewlineAndTab && (code === 0x09 || code === 0x0a)) {
      out += text[i];
      inCollapsed = false;
      continue;
    }
    if (allowNewlineAndTab && code === 0x0d) {
      if (text.charCodeAt(i + 1) !== 0x0a) out += '\n';
      inCollapsed = false;
      continue;
    }
    if (code < 0x20 || code === 0x7f) {
      if (!allowNewlineAndTab && !inCollapsed) {
        out += ' ';
        inCollapsed = true;
      }
      continue;
    }
    out += text[i];
    inCollapsed = false;
  }
  return out;
}

function readErrorSummary(err: Error): string {
  let name = 'Error';
  let message = '';
  try {
    if (typeof err.name === 'string' && err.name.trim()) name = err.name.trim();
  } catch {
    name = 'Error';
  }
  try {
    if (typeof err.message === 'string' && err.message.trim()) message = err.message.trim();
  } catch {
    message = '';
  }
  return message ? `${name}: ${message}` : name;
}

function toSafeJsonValue(value: unknown, ancestors: WeakSet<object>, depth: number): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return scrubBounded(value, MAX_SERIALIZE_CHARS, true);
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'bigint') return String(value);
  if (typeof value === 'symbol') return value.description ? `Symbol(${value.description})` : 'Symbol()';
  if (typeof value === 'function') return undefined;

  if (typeof value === 'object') {
    if (value instanceof Error) {
      return { name: safeErrorProp(value, 'name', 'Error'), message: safeErrorProp(value, 'message', '') };
    }
    if (value instanceof Date) {
      try {
        const ms = value.getTime();
        return Number.isFinite(ms) ? value.toISOString() : '[invalid date]';
      } catch {
        return '[invalid date]';
      }
    }
    if (value instanceof RegExp) return String(value);
    if (ancestors.has(value)) return '[circular]';
    if (depth >= MAX_SERIALIZE_DEPTH) return '[max-depth]';

    ancestors.add(value);
    try {
      if (Array.isArray(value)) {
        const out: unknown[] = [];
        const limit = Math.min(value.length, MAX_SERIALIZE_ITEMS);
        for (let i = 0; i < limit; i += 1) {
          try {
            const converted = toSafeJsonValue(value[i], ancestors, depth + 1);
            out.push(converted === undefined ? null : converted);
          } catch {
            out.push('[unreadable]');
          }
        }
        if (value.length > MAX_SERIALIZE_ITEMS) out.push('[truncated]');
        return out;
      }
      if (value instanceof Set) {
        const out: unknown[] = [];
        let count = 0;
        for (const item of value) {
          if (count >= MAX_SERIALIZE_ITEMS) {
            out.push('[truncated]');
            break;
          }
          try {
            out.push(toSafeJsonValue(item, ancestors, depth + 1));
          } catch {
            out.push('[unreadable]');
          }
          count += 1;
        }
        return out;
      }
      if (value instanceof Map) {
        const out: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
        let count = 0;
        for (const [k, v] of value) {
          if (count >= MAX_SERIALIZE_ITEMS) break;
          const key = sliceSafe(safeStringifyValue(k), 64) || `entry_${count}`;
          try {
            Object.defineProperty(out, key, {
              value: toSafeJsonValue(v, ancestors, depth + 1),
              enumerable: true,
              configurable: true,
              writable: true,
            });
          } catch {
            Object.defineProperty(out, key, {
              value: '[unreadable]',
              enumerable: true,
              configurable: true,
              writable: true,
            });
          }
          count += 1;
        }
        return out;
      }

      const out: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
      let keys: string[];
      try {
        keys = Object.keys(value);
      } catch {
        return '[unserializable]';
      }
      const limit = Math.min(keys.length, MAX_SERIALIZE_ITEMS);
      for (let i = 0; i < limit; i += 1) {
        const key = keys[i];
        try {
          const rawProp = (value as Record<string, unknown>)[key];
          const converted = toSafeJsonValue(rawProp, ancestors, depth + 1);
          if (converted !== undefined) {
            Object.defineProperty(out, key, {
              value: converted,
              enumerable: true,
              configurable: true,
              writable: true,
            });
          }
        } catch {
          Object.defineProperty(out, key, {
            value: '[unreadable]',
            enumerable: true,
            configurable: true,
            writable: true,
          });
        }
      }
      if (keys.length > MAX_SERIALIZE_ITEMS) {
        Object.defineProperty(out, '_truncated', {
          value: true,
          enumerable: true,
          configurable: true,
          writable: true,
        });
      }
      return out;
    } finally {
      ancestors.delete(value);
    }
  }
  return undefined;
}

function safeErrorProp(err: Error, prop: 'name' | 'message', fallback: string): string {
  try {
    const val = err[prop];
    return typeof val === 'string' ? scrubBounded(val, MAX_SERIALIZE_CHARS, true) : fallback;
  } catch {
    return fallback;
  }
}

function safeStringifyValue(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
  if (typeof value === 'boolean' || typeof value === 'bigint') return String(value);
  if (typeof value === 'symbol') return value.description ? `Symbol(${value.description})` : 'Symbol()';
  if (typeof value === 'function') return '';
  try {
    if (value instanceof Error) return readErrorSummary(value);
    const safeObj = toSafeJsonValue(value, new WeakSet<object>(), 0);
    const json = JSON.stringify(safeObj);
    return typeof json === 'string' ? scrubBounded(json, MAX_SERIALIZE_CHARS, true) : '';
  } catch {
    return '[unserializable]';
  }
}

function applyScrubRules(text: string): string {
  return text
    .replace(PEM_PRIVATE_KEY_RE, '<redacted>')
    .replace(COOKIE_QUOTED_KEY_RE, '$1$2$1$3<redacted>')
    .replace(COOKIE_HEADER_RE, '$1$2<redacted>')
    .replace(AUTH_QUOTED_KEY_RE, '$1$2$1$3<redacted>')
    .replace(AUTH_HEADER_RE, '$1$2<redacted>')
    .replace(SECRET_QUOTED_KEY_RE, '$1$2$1$3<redacted>')
    .replace(SECRET_KV_RE, '$1$2<redacted>')
    .replace(SECRET_PARAM_RE, '$1$2<redacted>')
    .replace(AUTH_SCHEME_RE, '$1 <redacted>')
    .replace(TOKEN_LITERAL_RE, '<token>')
    .replace(URL_USERINFO_RE, '$1<redacted>@')
    .replace(/file:\/\/\S*/gi, '<path>')
    .replace(/file%3a%2f%2f[^\s"'&;)]*/gi, '<path>')
    .replace(/(?<![A-Za-z0-9])[A-Za-z]:[\\/][^\s"'<>|]*/g, '<path>')
    .replace(/\\\\[^\s"'<>|]+/g, '<path>')
    .replace(/(^|[\s"'(=:])\/(?:home|Users|root|scratch|data|tmp|var|mnt|opt|private|Volumes)\/[^\s"')]*/g, '$1<path>')
    .replace(/(^|[\s"'(=&])%2[Ff](?:home|Users|root|scratch|data|tmp|var|mnt|opt|private|Volumes)%2[Ff][^\s"'&;)]*/g, '$1<path>')
    .replace(/(^|[\s"'(=:])~\/[^\s"')]*/g, '$1<path>');
}

function scrubBounded(raw: string, maxLen: number, allowNewlineAndTab: boolean): string {
  if (!raw) return '';
  const bounded = sliceSafe(raw, maxLen + MAX_SCRUB_LOOKAHEAD_CHARS);
  const redacted = applyScrubRules(stripUnsafeControlChars(bounded, allowNewlineAndTab));
  if (redacted.length <= maxLen) return redacted;
  return trimPartialPlaceholder(sliceSafe(redacted, maxLen));
}

/** Remove secrets, tokens, URL credentials, home-directory paths, file URLs and drive paths so no secret or user path leaves the app. */
export function scrubSensitive(text: string): string {
  const raw = safeStringifyValue(text);
  if (!raw) return '';
  return scrubBounded(raw, MAX_SCRUB_INPUT_CHARS, true);
}

function sanitizeLineField(value: unknown, maxLen: number): string {
  const raw = safeStringifyValue(value);
  if (!raw) return '';
  const cleaned = stripUnsafeControlChars(raw, false).replace(/\s+/g, ' ').trim();
  if (!cleaned) return '';
  const scrubbed = scrubSensitive(cleaned);
  return trimPartialPlaceholder(sliceSafe(scrubbed, maxLen)).trimEnd();
}

function safeRepoUrl(repo: unknown): string {
  if (typeof repo !== 'string') return FEEDBACK_REPO_URL;
  const trimmed = repo.trim();
  if (!trimmed || trimmed.length > MAX_REPO_URL_CHARS) return FEEDBACK_REPO_URL;
  try {
    const parsed = new URL(trimmed);
    if (
      parsed.protocol !== 'https:' ||
      parsed.username !== '' ||
      parsed.password !== '' ||
      parsed.search !== '' ||
      parsed.hash !== ''
    ) {
      return FEEDBACK_REPO_URL;
    }
    const cleanPath = parsed.pathname.replace(/\/+$/, '');
    const normalized = `${parsed.origin}${cleanPath}`;
    return normalized.length <= MAX_REPO_URL_CHARS ? normalized : FEEDBACK_REPO_URL;
  } catch {
    return FEEDBACK_REPO_URL;
  }
}

function detectOs(ua: string): string {
  const safeUa = typeof ua === 'string' ? sliceSafe(ua, MAX_UA_CHARS) : '';
  if (/Windows NT 10/.test(safeUa)) return 'Windows 10/11';
  if (/Windows/.test(safeUa)) return 'Windows';
  if (/iPhone|iPad/.test(safeUa)) return 'iOS';
  const mac = /Mac OS X (\d+)[._](\d+)/.exec(safeUa);
  // Browsers froze this number at 10.15 on every later macOS, so 10.15 says nothing.
  if (mac && !(mac[1] === '10' && mac[2] === '15')) return `macOS ${mac[1]}.${mac[2]}`;
  if (/Mac OS X/.test(safeUa)) return 'macOS (version not reported)';
  if (/Android/.test(safeUa)) return 'Android';
  if (/Linux|X11/.test(safeUa)) return 'Linux';
  return 'unknown';
}

let hintedOs = '';

type ClientHints = { platform?: string; platformVersion?: string };
type HintSource = { getHighEntropyValues?: (hints: string[]) => Promise<ClientHints> };

/** Chromium tells the true OS version through client hints; other browsers have no such API. */
async function loadHintedOs(source: HintSource): Promise<void> {
  try {
    const { platform, platformVersion = '' } = (await source.getHighEntropyValues?.(['platformVersion'])) ?? {};
    const major = parseInt(platformVersion, 10);
    // Windows 11 reports 13 or higher here, Windows 10 reports 1 to 10.
    if (platform === 'Windows') hintedOs = major >= 13 ? 'Windows 11' : major > 0 ? 'Windows 10' : '';
    else hintedOs = platform ? `${platform} ${platformVersion}`.trim() : '';
  } catch {
    // Keep the user-agent answer.
  }
}

function detectBrowser(ua: string): string {
  const safeUa = typeof ua === 'string' ? sliceSafe(ua, MAX_UA_CHARS) : '';
  const m =
    /(Edg|OPR|Firefox|Chrome|Version)\/(\d+)/.exec(safeUa) ?? /(Safari)\/(\d+)/.exec(safeUa);
  if (!m) return 'unknown';
  const name = { Edg: 'Edge', OPR: 'Opera', Version: 'Safari' }[m[1]] ?? m[1];
  return `${name} ${m[2]}`;
}

function detectEngine(): Diagnostics['engine'] {
  try {
    if (isTauriRuntime()) return 'desktop';
  } catch {
    // Fall through to browser detection.
  }
  try {
    const host = typeof window !== 'undefined' ? window.location?.hostname ?? '' : '';
    return host === 'localhost' || host === '127.0.0.1' || host === '[::1]' ? 'local server' : 'browser';
  } catch {
    return 'browser';
  }
}

export function collectDiagnostics(): Diagnostics {
  let activeScale = 'unknown';
  let suite = 'unknown';
  let objectId = 'unknown';
  let view = 'unknown';
  try {
    const s = store.get();
    if (s && typeof s === 'object') {
      activeScale = sanitizeLineField(s.activeScale, 128) || 'unknown';
      suite = sanitizeLineField(s.activeObject?.suite, 128) || 'unknown';
      objectId = sanitizeLineField(s.activeObject?.id, 256) || 'unknown';
      const layoutMode = sanitizeLineField(s.layoutMode, 64) || 'unknown';
      const renderMode = sanitizeLineField(s.renderMode, 64) || 'unknown';
      const uiMode = sanitizeLineField(s.uiMode, 64) || 'unknown';
      view = `${layoutMode} layout, ${renderMode} render, ${uiMode} mode`;
    }
  } catch {
    // Keep safe defaults when store state cannot be read.
  }

  let ua = '';
  try {
    ua = typeof navigator !== 'undefined' && typeof navigator.userAgent === 'string' ? navigator.userAgent : '';
  } catch {
    ua = '';
  }

  let build: string | undefined;
  try {
    const rawBuild = (import.meta as { env?: Record<string, string | undefined> }).env?.VITE_BUILD_COMMIT;
    if (typeof rawBuild === 'string') {
      const cleaned = sanitizeLineField(rawBuild, 12);
      if (cleaned) build = cleaned;
    }
  } catch {
    build = undefined;
  }

  let gpuTier: string | undefined;
  try {
    const rawTier = gpuTierText();
    if (typeof rawTier === 'string') {
      const cleaned = sanitizeLineField(rawTier, 512);
      if (cleaned) gpuTier = cleaned;
    }
  } catch {
    gpuTier = undefined;
  }

  let webgpu: string | undefined;
  try {
    webgpu = sanitizeLineField(webGpuText(), 512) || undefined;
  } catch {
    webgpu = undefined;
  }

  const rawLastError = getLastErrorToast();
  const scrubbedLastError = rawLastError ? sanitizeLineField(rawLastError, MAX_LAST_ERROR_CHARS) : '';

  return {
    version: sanitizeLineField(APP_VERSION, MAX_VERSION_CHARS) || 'unknown',
    build,
    engine: detectEngine(),
    os: sanitizeLineField(getDesktopOsVersion() || hintedOs, 64) || detectOs(ua),
    browser: detectBrowser(ua),
    scale: activeScale,
    suite,
    objectId,
    view,
    gpuTier,
    webgpu,
    lastError: scrubbedLastError || undefined,
  };
}

export function diagnosticsLines(d: Diagnostics): string[] {
  const safeD = (d && typeof d === 'object' ? d : {}) as Partial<Record<keyof Diagnostics, unknown>>;
  const version = sanitizeLineField(safeD.version, MAX_VERSION_CHARS) || 'unknown';
  const build = sanitizeLineField(safeD.build, 64);
  const engine = sanitizeLineField(safeD.engine, 64) || 'unknown';
  const os = sanitizeLineField(safeD.os, 64) || 'unknown';
  const browser = sanitizeLineField(safeD.browser, 64) || 'unknown';
  const scale = sanitizeLineField(safeD.scale, 128) || 'unknown';
  const suite = sanitizeLineField(safeD.suite, 128) || 'unknown';
  const objectId = sanitizeLineField(safeD.objectId, 256) || 'unknown';
  const view = sanitizeLineField(safeD.view, MAX_FIELD_CHARS) || 'unknown';
  const gpuTier = sanitizeLineField(safeD.gpuTier, 512);
  const webgpu = sanitizeLineField(safeD.webgpu, 512);
  const lastError = sanitizeLineField(safeD.lastError, MAX_LAST_ERROR_CHARS);

  const lines = [
    `HaloSight version: ${version}`,
    ...(build ? [`Build commit: ${build}`] : []),
    `Engine: ${engine}`,
    `OS: ${os}`,
    `Browser: ${browser}`,
    `Scale: ${scale}`,
    `Suite: ${suite}`,
    `Object: ${objectId}`,
    `View: ${view}`,
    ...(gpuTier ? [`3D tier: ${gpuTier}`] : []),
    ...(webgpu ? [`WebGPU: ${webgpu}`] : []),
    `Last error message: ${lastError || 'none'}`,
  ];
  return lines.map((l) => scrubSensitive(l));
}

export function diagnosticsText(d: Diagnostics): string {
  const joined = diagnosticsLines(d).join('\n');
  if (joined.length <= MAX_DIAGNOSTICS_TEXT_CHARS) return joined;
  return trimPartialPlaceholder(sliceSafe(joined, MAX_DIAGNOSTICS_TEXT_CHARS));
}

/** Pre-filled issue-form URL. Field ids `version` and `diagnostics` match the .github issue forms. */
export function buildIssueUrl(kind: FeedbackKind, d: Diagnostics, repo = FEEDBACK_REPO_URL): string {
  const safeKind: FeedbackKind =
    typeof kind === 'string' && Object.prototype.hasOwnProperty.call(FEEDBACK_KINDS, kind)
      ? kind
      : 'feedback';
  const { template, titlePrefix } = FEEDBACK_KINDS[safeKind];
  const baseRepo = safeRepoUrl(repo);
  const safeVersion =
    sanitizeLineField(d && typeof d === 'object' ? d.version : undefined, MAX_VERSION_CHARS) ||
    'unknown';
  const make = (diag: string) => {
    const q = new URLSearchParams({ template, title: titlePrefix, version: safeVersion, diagnostics: diag });
    return `${baseRepo}/issues/new?${q.toString()}`;
  };
  const lines = diagnosticsLines(d);
  let url = make(lines.join('\n'));
  let keep = lines.length;
  while (url.length > FEEDBACK_MAX_URL_LENGTH && keep > 1) {
    keep -= 1;
    url = make([...lines.slice(0, keep), FEEDBACK_TRUNCATION_NOTE].join('\n'));
  }
  if (url.length > FEEDBACK_MAX_URL_LENGTH) {
    url = make(FEEDBACK_TRUNCATION_NOTE);
  }
  if (url.length > FEEDBACK_MAX_URL_LENGTH) {
    url = make('');
  }
  return url;
}

export async function openFeedback(kind: FeedbackKind): Promise<void> {
  const url = buildIssueUrl(kind, collectDiagnostics());
  if (isTauriRuntime()) {
    await openExternalHttpsUrl(url);
  } else if (typeof window !== 'undefined' && typeof window.open === 'function') {
    window.open(url, '_blank', 'noopener,noreferrer');
  } else {
    throw new Error('Browser window opener is unavailable');
  }
}

export type FeedbackCommand = 'report-problem' | 'send-feedback' | 'copy-diagnostics';

/** Single entry point for the Help menu and the command palette. */
export async function runFeedbackCommand(
  cmd: FeedbackCommand,
  notify: (message: string, sub?: string) => void = () => {},
  copy: (text: string) => Promise<boolean> = async (t) => {
    try {
      await navigator.clipboard.writeText(t);
      return true;
    } catch {
      return false;
    }
  },
): Promise<void> {
  const safeNotify = typeof notify === 'function' ? notify : () => {};
  // Awaited only where it exists, so Safari still copies and opens inside the click.
  const hints = typeof navigator === 'undefined' ? undefined : (navigator as { userAgentData?: HintSource }).userAgentData;
  if (hints?.getHighEntropyValues) await loadHintedOs(hints);
  if (cmd === 'copy-diagnostics') {
    let ok = false;
    try {
      ok = Boolean(await copy(diagnosticsText(collectDiagnostics())));
    } catch {
      ok = false;
    }
    safeNotify(ok ? 'Copied diagnostics' : 'Could not copy diagnostics');
    return;
  }
  try {
    await openFeedback(cmd === 'report-problem' ? 'bug' : 'feedback');
  } catch {
    safeNotify('Could not open the browser', 'Use Copy Diagnostics and open an issue on GitHub');
  }
}
