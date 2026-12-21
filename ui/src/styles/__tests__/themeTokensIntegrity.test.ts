import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { ACCENT_THEME_OPTIONS, type AccentThemeTokens } from '../../state/settingsStore';
import { getPlotTheme } from '../../utils/plotTheme';

const uiRoot = process.cwd();
const srcRoot = join(uiRoot, 'src');

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, (match) => '\n'.repeat((match.match(/\n/g) ?? []).length));
}

function extractRuleBody(css: string, selector: string): string {
  const idx = css.indexOf(selector);
  assert.notEqual(idx, -1, `Expected CSS selector block: ${selector}`);
  const openBrace = css.indexOf('{', idx);
  assert.notEqual(openBrace, -1, `Expected opening brace after selector: ${selector}`);
  let depth = 1;
  let pos = openBrace + 1;
  while (pos < css.length && depth > 0) {
    const ch = css[pos];
    if (ch === '{') depth += 1;
    else if (ch === '}') depth -= 1;
    pos += 1;
  }
  assert.equal(depth, 0, `Unclosed CSS block for selector: ${selector}`);
  return css.slice(openBrace + 1, pos - 1);
}

function parseCustomPropDecls(block: string): { key: string; value: string }[] {
  const decls: { key: string; value: string }[] = [];
  for (const match of block.matchAll(/(--[a-zA-Z0-9_-]+)\s*:\s*([^;]+);/g)) {
    decls.push({ key: match[1], value: match[2].trim() });
  }
  return decls;
}

function walkFiles(dir: string, predicate: (fullPath: string) => boolean): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      results.push(...walkFiles(full, predicate));
    } else if (predicate(full)) {
      results.push(full);
    }
  }
  return results.sort();
}

function relativeLuminance(hex: string): number {
  const h = hex.replace('#', '');
  assert.match(h, /^[0-9a-fA-F]{6}$/, `Expected 6-digit hex color, got "${hex}"`);
  const channels = [0, 2, 4].map((offset) => {
    const s = parseInt(h.slice(offset, offset + 2), 16) / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

function contrastRatio(hexA: string, hexB: string): number {
  const la = relativeLuminance(hexA);
  const lb = relativeLuminance(hexB);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

interface ParsedVarCall {
  name: string;
  fallback: string | null;
}

/** Parse top-level `var(--name[, fallback])` calls with balanced parenthesis tracking. */
function findVarCalls(text: string): ParsedVarCall[] {
  const calls: ParsedVarCall[] = [];
  let searchFrom = 0;
  while (searchFrom < text.length) {
    const idx = text.indexOf('var(', searchFrom);
    if (idx === -1) break;
    const prev = idx > 0 ? text[idx - 1] : '';
    if (/[A-Za-z0-9_-]/.test(prev)) {
      searchFrom = idx + 4;
      continue;
    }
    let depth = 1;
    let pos = idx + 4;
    let commaPos = -1;
    while (pos < text.length && depth > 0) {
      const ch = text[pos];
      if (ch === '(') depth += 1;
      else if (ch === ')') depth -= 1;
      else if (ch === ',' && depth === 1 && commaPos === -1) commaPos = pos;
      pos += 1;
    }
    if (depth === 0) {
      const innerEnd = pos - 1;
      const name = (commaPos === -1 ? text.slice(idx + 4, innerEnd) : text.slice(idx + 4, commaPos)).trim();
      if (/^--[a-zA-Z0-9_-]+$/.test(name)) {
        const fallback = commaPos === -1 ? null : text.slice(commaPos + 1, innerEnd).trim();
        calls.push({ name, fallback });
      }
      searchFrom = pos;
    } else {
      searchFrom = idx + 4;
    }
  }
  return calls;
}

function varCallResolves(call: ParsedVarCall, defined: Set<string>): boolean {
  if (defined.has(call.name)) return true;
  if (call.fallback === null || call.fallback.length === 0) return false;
  const nested = findVarCalls(call.fallback);
  if (nested.length === 0) return true; // literal CSS fallback value
  return nested.some((n) => varCallResolves(n, defined));
}

function collectDefinedCustomProps(): { defined: Set<string>; cssFiles: string[]; tsFiles: string[] } {
  const cssFiles = walkFiles(srcRoot, (p) => p.endsWith('.css'));
  const htmlFile = resolve(uiRoot, 'index.html');
  const tsFiles = walkFiles(
    srcRoot,
    (p) => p.endsWith('.ts') && !p.includes('/__tests__/') && !p.includes('\\__tests__\\') && !p.includes('/test/') && !p.includes('\\test\\'),
  );

  const defined = new Set<string>();
  const declRe = /(?:^|[;{\s,"'`])(--[a-zA-Z0-9_-]+)\s*:/gm;
  const setPropRe = /setProperty\(\s*['"`](--[a-zA-Z0-9_-]+)['"`]/g;

  for (const file of [...cssFiles, htmlFile]) {
    const text = stripCssComments(readFileSync(file, 'utf8'));
    for (const match of text.matchAll(declRe)) defined.add(match[1]);
  }
  for (const file of tsFiles) {
    const text = readFileSync(file, 'utf8');
    for (const match of text.matchAll(declRe)) defined.add(match[1]);
    for (const match of text.matchAll(setPropRe)) defined.add(match[1]);
  }
  return { defined, cssFiles, tsFiles };
}

function detectCycles(decls: { key: string; value: string }[]): string[] {
  const deps = new Map<string, string[]>();
  for (const { key, value } of decls) {
    deps.set(
      key,
      findVarCalls(value).map((c) => c.name),
    );
  }
  const cycles: string[] = [];
  for (const start of deps.keys()) {
    const visited = new Set<string>();
    const stack = [...(deps.get(start) ?? [])];
    while (stack.length > 0) {
      const cur = stack.pop()!;
      if (cur === start) {
        cycles.push(start);
        break;
      }
      if (!visited.has(cur)) {
        visited.add(cur);
        stack.push(...(deps.get(cur) ?? []));
      }
    }
  }
  return cycles;
}

const ACCENT_KEY_MAP: Record<keyof AccentThemeTokens, string> = {
  accent: '--accent',
  accentSoft: '--accent-soft',
  accentBorder: '--accent-border',
  accentText: '--accent-text',
  focusRing: '--focus-ring',
  focusRingSoft: '--focus-ring-soft',
};

describe('Theme token integrity across dark, light, calm-graphite, accent, and plot themes', () => {
  const studioCss = stripCssComments(readFileSync(join(srcRoot, 'styles/studio.css'), 'utf8'));
  const calmCss = stripCssComments(readFileSync(join(srcRoot, 'styles/home-calm-graphite.css'), 'utf8'));
  const accentCss = stripCssComments(readFileSync(join(srcRoot, 'styles/accent-themes-optional.css'), 'utf8'));
  const { defined, cssFiles, tsFiles } = collectDefinedCustomProps();

  it('keeps studio.css dark and light token blocks duplicate-free, acyclic, and aligned', () => {
    const darkDecls = parseCustomPropDecls(extractRuleBody(studioCss, ":root,\n[data-theme='dark']"));
    const lightDecls = parseCustomPropDecls(extractRuleBody(studioCss, "[data-theme='light']"));

    const assertNoDuplicates = (label: string, decls: { key: string; value: string }[]) => {
      const seen = new Set<string>();
      for (const { key } of decls) {
        assert.ok(!seen.has(key), `Duplicate custom property "${key}" in ${label}`);
        seen.add(key);
      }
      return seen;
    };

    const darkKeys = assertNoDuplicates('studio.css dark', darkDecls);
    const lightKeys = assertNoDuplicates('studio.css light', lightDecls);

    assert.ok(darkKeys.size >= 60, `Expected >= 60 dark tokens in studio.css, got ${darkKeys.size}`);
    assert.ok(lightKeys.size >= 45, `Expected >= 45 light tokens in studio.css, got ${lightKeys.size}`);
    for (const key of lightKeys) {
      assert.ok(darkKeys.has(key), `Light token "${key}" is missing from studio.css dark block`);
    }

    assert.deepEqual(detectCycles(darkDecls), [], 'Cyclic custom-property ref in studio.css dark block');
    assert.deepEqual(detectCycles(lightDecls), [], 'Cyclic custom-property ref in studio.css light block');

    for (const [label, decls] of [['dark', darkDecls], ['light', lightDecls]] as const) {
      for (const { key, value } of decls) {
        for (const call of findVarCalls(value)) {
          assert.ok(
            varCallResolves(call, defined),
            `Unresolved var(${call.name}) inside studio.css ${label} token "${key}"`,
          );
        }
      }
    }

    // Strict monotonic z-index layering scale
    const darkMap = new Map(darkDecls.map((d) => [d.key, d.value]));
    const zOrder = [
      '--z-drawer',
      '--z-menu',
      '--z-floating',
      '--z-floating-dock',
      '--z-modal',
      '--z-modal-top',
      '--z-palette',
      '--z-dnd',
      '--z-toast',
      '--z-tooltip',
    ];
    let prevZ = -Infinity;
    for (const zKey of zOrder) {
      const raw = darkMap.get(zKey);
      assert.ok(raw !== undefined, `Missing z-index token ${zKey}`);
      const val = Number(raw);
      assert.ok(Number.isFinite(val) && val > prevZ, `Expected ${zKey} (${raw}) > ${prevZ}`);
      prevZ = val;
    }
  });

  it('keeps home-calm-graphite.css dark/light token parity and WCAG AA (>= 4.5:1) contrast', () => {
    const darkDecls = parseCustomPropDecls(extractRuleBody(calmCss, ":root,\n[data-theme='dark']"));
    const lightDecls = parseCustomPropDecls(extractRuleBody(calmCss, "[data-theme='light']"));
    const darkMap = new Map(darkDecls.map((d) => [d.key, d.value]));
    const lightMap = new Map(lightDecls.map((d) => [d.key, d.value]));

    assert.equal(darkMap.size, darkDecls.length, 'Duplicate token in calm-graphite dark block');
    assert.equal(lightMap.size, lightDecls.length, 'Duplicate token in calm-graphite light block');
    assert.deepEqual([...darkMap.keys()].sort(), [...lightMap.keys()].sort());

    for (const [label, map] of [['dark', darkMap], ['light', lightMap]] as const) {
      for (const fgKey of ['--calm-text-primary', '--calm-text-secondary']) {
        for (const bgKey of ['--calm-surface', '--calm-surface-subtle']) {
          const ratio = contrastRatio(map.get(fgKey)!, map.get(bgKey)!);
          assert.ok(ratio >= 4.5, `Calm-graphite ${label} ${fgKey} on ${bgKey}: ${ratio.toFixed(2)}:1 < 4.5:1`);
        }
      }
      for (const bgKey of ['--calm-primary-bg', '--calm-primary-hover']) {
        const ratio = contrastRatio(map.get('--calm-primary-fg')!, map.get(bgKey)!);
        assert.ok(
          ratio >= 4.5,
          `Calm-graphite ${label} --calm-primary-fg on ${bgKey}: ${ratio.toFixed(2)}:1 < 4.5:1`,
        );
      }
    }
  });

  it('keeps ACCENT_THEME_OPTIONS synchronized with studio.css and accent-themes-optional.css under :not([data-cvd])', () => {
    const combinedAccentCss = `${studioCss}\n${accentCss}`;
    assert.ok(ACCENT_THEME_OPTIONS.length >= 6);

    for (const opt of ACCENT_THEME_OPTIONS) {
      for (const mode of ['dark', 'light'] as const) {
        const selector = `[data-theme='${mode}'][data-accent-theme='${opt.id}']:not([data-cvd='true'])`;
        const cssMap = new Map(parseCustomPropDecls(extractRuleBody(combinedAccentCss, selector)).map((d) => [d.key, d.value]));
        const tokens = opt[mode];
        for (const [tsKey, cssKey] of Object.entries(ACCENT_KEY_MAP) as [keyof AccentThemeTokens, string][]) {
          assert.equal(
            cssMap.get(cssKey),
            tokens[tsKey],
            `Accent theme "${opt.id}" (${mode}) token ${cssKey} drifted between CSS and settingsStore.ts`,
          );
        }
      }
    }
  });

  it('resolves every CSS var(--...) reference without a literal fallback across ui/src/', () => {
    const unresolved: string[] = [];

    for (const file of cssFiles) {
      const rel = relative(uiRoot, file).replace(/\\/g, '/');
      const text = stripCssComments(readFileSync(file, 'utf8'));
      for (const call of findVarCalls(text)) {
        if (!varCallResolves(call, defined)) {
          unresolved.push(`${rel}: var(${call.name}${call.fallback ? `, ${call.fallback}` : ''})`);
        }
      }
    }

    for (const file of tsFiles) {
      const rel = relative(uiRoot, file).replace(/\\/g, '/');
      const text = readFileSync(file, 'utf8');
      for (const call of findVarCalls(text)) {
        if (!varCallResolves(call, defined)) {
          unresolved.push(`${rel}: var(${call.name}${call.fallback ? `, ${call.fallback}` : ''})`);
        }
      }
    }

    assert.deepEqual(unresolved, [], `Unresolved CSS custom-property references:\n${unresolved.join('\n')}`);
  });

  it('keeps plotTheme light and dark palettes aligned with WCAG AA text contrast', () => {
    const light = getPlotTheme(true);
    const dark = getPlotTheme(false);

    assert.equal(light.isLight, true);
    assert.equal(dark.isLight, false);
    assert.deepEqual(Object.keys(light).sort(), Object.keys(dark).sort());
    assert.ok(light.ions.length >= 6);
    assert.equal(light.ions.length, dark.ions.length);

    for (const [label, theme] of [['light', light], ['dark', dark]] as const) {
      for (const fgKey of ['text', 'textSec', 'textMuted', 'muted'] as const) {
        for (const bgKey of ['bg', 'panelBg'] as const) {
          const ratio = contrastRatio(theme[fgKey], theme[bgKey]);
          assert.ok(ratio >= 4.5, `plotTheme ${label} ${fgKey} on ${bgKey}: ${ratio.toFixed(2)}:1 < 4.5:1`);
        }
      }
      for (const ionColor of theme.ions) {
        assert.match(ionColor, /^#[0-9a-fA-F]{6}$/, `plotTheme ${label} invalid ion hex "${ionColor}"`);
      }
    }
  });
});
