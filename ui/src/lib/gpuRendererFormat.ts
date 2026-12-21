const ANGLE_VENDOR_PART_RE =
  /^(?:(?:apple|nvidia|amd|intel|google|ati|microsoft|qualcomm|arm|mesa(?:\/x\.org)?|vmware|parallels|broadcom|imagination|vivante|x\.org|advanced\s+micro\s+devices)(?:\s+(?:technologies|corporation|corp\.?|inc\.?|llc|ltd\.?|co\.?|semiconductor|graphics|electronics))*\.?(?:\s*\([^()]*\))?|inc\.?|corp\.?|llc|ltd\.?)$/i;

const ANGLE_IGNORED_PART_RE =
  /^(?:d3d11|d3d9|direct3d\d*|opengl(?:\s+es)?\s*[\d.]*|metal|vulkan(?:\s+[\d.]+)?|swiftshader\s+driver)$/i;

const MAX_RENDERER_INPUT_CHARS = 4096;

function splitTopLevelCommas(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '(') depth += 1;
    else if (ch === ')' && depth > 0) depth -= 1;
    else if (ch === ',' && depth === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts;
}

function hasBalancedParens(text: string): boolean {
  let depth = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '(') depth += 1;
    else if (ch === ')') {
      depth -= 1;
      if (depth < 0) return false;
    }
  }
  return depth === 0;
}

function unwrapOuterParenCall(text: string, prefixRe: RegExp): string | null {
  const match = prefixRe.exec(text);
  if (!match || !text.endsWith(')')) return null;
  const inner = text.slice(match[0].length, -1);
  if (!inner || !hasBalancedParens(inner)) return null;
  return inner;
}

function stripTrailingParenGroups(text: string): string {
  let end = text.length;
  while (end > 0) {
    let i = end;
    while (i > 0 && /\s/.test(text[i - 1])) i -= 1;
    if (i === 0 || text[i - 1] !== ')') break;
    let j = i - 1;
    while (j > 0 && text[j - 1] !== '(' && text[j - 1] !== ')') j -= 1;
    if (j === 0 || text[j - 1] !== '(') break;
    end = j - 1;
  }
  if (end === text.length) return text;
  while (end > 0 && /\s/.test(text[end - 1])) end -= 1;
  return text.slice(0, end);
}

function isEdgePunctuation(ch: string): boolean {
  return ch === ',' || ch === ':' || ch === '/' || ch === '-' || /\s/.test(ch);
}

function trimEdgePunctuation(text: string): string {
  let start = 0;
  let end = text.length;
  while (start < end && isEdgePunctuation(text[start])) start += 1;
  while (end > start && isEdgePunctuation(text[end - 1])) end -= 1;
  return start === 0 && end === text.length ? text : text.slice(start, end);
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

function truncateWithEllipsis(label: string, limit: number): string {
  if (label.length <= limit) return label;
  const cut = sliceSafe(label, limit - 1);
  return `${cut.trimEnd()}…`;
}

/**
 * Format raw WebGL2/ANGLE renderer strings into a compact GPU model label
 * suitable for status bars and telemetry HUDs.
 */
export function formatCompactGpuRenderer(raw: string, maxChars = 22): string {
  if (typeof raw !== 'string') return 'WebGL2';
  const trimmed = raw.trim();
  if (!trimmed) return 'WebGL2';

  const bounded = sliceSafe(trimmed, MAX_RENDERER_INPUT_CHARS);
  const cleaned = replaceControlRunsWithSpace(bounded).trim();
  if (!cleaned) return 'WebGL2';

  const limit = Number.isFinite(maxChars) ? Math.max(2, Math.floor(maxChars)) : 22;
  let label = cleaned;

  const angleInner = unwrapOuterParenCall(label, /^ANGLE\s*\(/i);
  if (angleInner !== null) {
    const parts = splitTopLevelCommas(angleInner)
      .map((p) => p.trim())
      .filter(
        (p) =>
          p.length > 0 &&
          !/^unspecified version$/i.test(p) &&
          !ANGLE_IGNORED_PART_RE.test(p),
      );
    const nonVendor = parts.find((p) => !ANGLE_VENDOR_PART_RE.test(p));
    label = nonVendor ?? parts[1] ?? parts[0] ?? angleInner;
  }

  label = label
    .replace(/^ANGLE\s+(?:Metal|OpenGL|D3D\d*|Vulkan)\s+Renderer:\s*/i, '')
    .replace(/^Mesa\s+/i, '');

  const vulkanInner = unwrapOuterParenCall(label, /^Vulkan\s+[\d.]+\s*\(/i);
  if (vulkanInner !== null) {
    label = vulkanInner;
  }

  label = label
    .replace(/\((?:R|TM|C)\)/gi, '')
    .replace(/[®™]/g, '')
    .replace(/\bDirect3D\d*(?:\s+vs_\d+_\d+)?(?:\s+ps_\d+_\d+)?/gi, '')
    .replace(/\b(?:vs|ps)_\d+_\d+\b/gi, '')
    .replace(/\bUnspecified Version\b/gi, '')
    .replace(/\bOpenGL\s+(?:ES\s+)?(?:[\d.]+|Engine)\b/gi, '')
    .replace(/\bMetal\s+[\d.]+\b/gi, '')
    .replace(/\/PCIe(?:\/SSE\d+)?/gi, '')
    .replace(/\(\s*0x[0-9a-f]+\s*\)/gi, '');

  label = stripTrailingParenGroups(label)
    .replace(/^NVIDIA\s+(?=(?:GeForce|Quadro|Tesla|TITAN|RTX|GTX)\b)/i, '')
    .replace(/^AMD\s+(?=Radeon\b)/i, '')
    .replace(/\s+/g, ' ');

  label = trimEdgePunctuation(label)
    .replace(/\bIris\s+Xe\s+Graphics$/i, 'Iris Xe')
    .trim();

  if (!label) label = cleaned;
  return truncateWithEllipsis(label, limit);
}
