const ANGLE_VENDOR_PART_RE =
  /^(?:(?:apple|nvidia|amd|intel|google|ati|microsoft|qualcomm|arm|mesa(?:\/x\.org)?|vmware|parallels|broadcom|imagination|vivante|x\.org|advanced\s+micro\s+devices)(?:\s+(?:technologies|corporation|corp\.?|inc\.?|llc|ltd\.?|co\.?|semiconductor|graphics|electronics))*\.?(?:\s*\([^()]*\))?|inc\.?|corp\.?|llc|ltd\.?)$/i;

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

/**
 * Format raw WebGL2/ANGLE renderer strings into a compact GPU model label
 * suitable for status bars and telemetry HUDs.
 */
export function formatCompactGpuRenderer(raw: string, maxChars = 22): string {
  const cleaned = (raw ?? '').trim();
  if (!cleaned) return 'WebGL2';

  const limit = Number.isFinite(maxChars) ? Math.max(2, Math.floor(maxChars)) : 22;
  let label = cleaned;

  const angleMatch = label.match(/^ANGLE\s*\((.+)\)$/i);
  if (angleMatch) {
    const inner = angleMatch[1];
    const parts = splitTopLevelCommas(inner)
      .map((p) => p.trim())
      .filter(
        (p) =>
          p.length > 0 &&
          !/^unspecified version$/i.test(p) &&
          !/^(?:d3d11|d3d9|direct3d\d*|opengl(?:\s+es)?\s*[\d.]*|metal|vulkan(?:\s+[\d.]+)?|swiftshader\s+driver)$/i.test(
            p,
          ),
      );
    const nonVendor = parts.find((p) => !ANGLE_VENDOR_PART_RE.test(p));
    label = nonVendor ?? parts[1] ?? parts[0] ?? inner;
  }

  label = label
    .replace(/^ANGLE\s+(?:Metal|OpenGL|D3D\d*|Vulkan)\s+Renderer:\s*/i, '')
    .replace(/^Mesa\s+/i, '')
    .replace(/^Vulkan\s+[\d.]+\s*\((.+)\)$/i, '$1')
    .replace(/\((?:R|TM|C)\)/gi, '')
    .replace(/[®™]/g, '')
    .replace(/\bDirect3D\d*(?:\s+vs_\d+_\d+)?(?:\s+ps_\d+_\d+)?/gi, '')
    .replace(/\b(?:vs|ps)_\d+_\d+\b/gi, '')
    .replace(/\bUnspecified Version\b/gi, '')
    .replace(/\bOpenGL\s+(?:ES\s+)?(?:[\d.]+|Engine)\b/gi, '')
    .replace(/\bMetal\s+[\d.]+\b/gi, '')
    .replace(/\/PCIe(?:\/SSE\d+)?/gi, '')
    .replace(/\(\s*0x[0-9a-f]+\s*\)/gi, '')
    .replace(/(?:\s*\([^()]*\))+\s*$/g, '')
    .replace(/^NVIDIA\s+(?=(?:GeForce|Quadro|Tesla|TITAN|RTX|GTX)\b)/i, '')
    .replace(/^AMD\s+(?=Radeon\b)/i, '')
    .replace(/\s+/g, ' ')
    .replace(/^[\s,:/-]+|[\s,:/-]+$/g, '')
    .replace(/\bIris\s+Xe\s+Graphics$/i, 'Iris Xe')
    .trim();

  if (!label) label = cleaned;
  if (label.length <= limit) return label;
  return `${label.slice(0, limit - 1).trimEnd()}…`;
}
