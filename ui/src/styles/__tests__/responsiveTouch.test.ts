import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { isNarrowViewport } from '../../state/store';

const srcRoot = resolve(process.cwd(), 'src');
const studioCss = readFileSync(join(srcRoot, 'styles/studio.css'), 'utf8');
const floatingCss = readFileSync(join(srcRoot, 'styles/floating-windows.css'), 'utf8');

/** Bodies of every `@media <query> {...}` block, found by brace counting. */
function mediaBlocks(css: string, query: string): string[] {
  const out: string[] = [];
  let at = css.indexOf(`@media ${query}`);
  while (at !== -1) {
    const open = css.indexOf('{', at);
    let depth = 0;
    let i = open;
    for (; i < css.length; i++) {
      if (css[i] === '{') depth++;
      else if (css[i] === '}' && --depth === 0) break;
    }
    out.push(css.slice(open + 1, i));
    at = css.indexOf(`@media ${query}`, i);
  }
  return out;
}

function ruleBody(css: string, selector: string): string {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = css.match(new RegExp(`(?:^|[}\\s])${esc}\\s*\\{([^}]*)\\}`));
  assert.ok(m, `missing rule ${selector}`);
  return m[1];
}

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return name === '__tests__' ? [] : walk(full);
    return /\.(css|ts)$/.test(name) ? [full] : [];
  });
}

describe('responsive and touch layout', () => {
  it('sizes viewport-height boxes with the dynamic --vh token, never a bare 100vh', () => {
    assert.match(studioCss, /:root\s*\{\s*--vh:\s*100vh;\s*\}/);
    assert.match(studioCss, /@supports\s*\(height:\s*100dvh\)\s*\{\s*:root\s*\{\s*--vh:\s*100dvh;\s*\}\s*\}/);

    const offenders: string[] = [];
    for (const file of [...walk(join(srcRoot, 'styles')), ...walk(join(srcRoot, 'components'))]) {
      const text = readFileSync(file, 'utf8')
        .replace(/var\(--vh, 100vh\)/g, '')
        .replace(/--vh:\s*100vh;/g, '');
      text.split('\n').forEach((line, i) => {
        if (/\b100vh\b/.test(line)) offenders.push(`${file.slice(srcRoot.length + 1)}:${i + 1}`);
      });
    }
    assert.deepEqual(offenders, []);
  });

  it('shows the rail drawer as an overlay sheet at <=820px instead of hiding it while the toggle says expanded', () => {
    const narrow = mediaBlocks(studioCss, '(max-width: 820px)').join('\n');
    assert.doesNotMatch(narrow, /\.rail-hide-collapsed\s*\{[^}]*display:\s*none/);
    const sheet = ruleBody(narrow, '.scale-rail:not(.collapsed) .rail-drawer');
    assert.match(sheet, /position:\s*absolute;/);
    assert.match(sheet, /left:\s*48px;/);
    assert.match(sheet, /background:\s*var\(--bg-chrome\);/);
    assert.match(ruleBody(narrow, '.scale-rail'), /overflow:\s*visible;/);
    // A collapsed rail still hides the drawer at every width.
    assert.match(ruleBody(studioCss, '.scale-rail.collapsed .rail-hide-collapsed'), /display:\s*none !important;/);
  });

  it('starts with the rail closed on a first visit at <=820px only', () => {
    const g = globalThis as Record<string, unknown>;
    const prev = g.window;
    try {
      g.window = { matchMedia: (q: string) => ({ matches: q === '(max-width: 820px)' }) };
      assert.equal(isNarrowViewport(), true);
      g.window = { matchMedia: () => ({ matches: false }) };
      assert.equal(isNarrowViewport(), false);
      g.window = undefined;
      assert.equal(isNarrowViewport(), false);
    } finally {
      g.window = prev;
    }
    const storeSrc = readFileSync(join(srcRoot, 'state/store.ts'), 'utf8');
    assert.match(storeSrc, /railCollapsed: boolean = Boolean\(savedState\.railCollapsed \?\? isNarrowViewport\(\)\)/);
  });

  it('keeps touch drags on the split divider and window titlebars from being taken as a page pan', () => {
    assert.match(ruleBody(studioCss, '.split-divider'), /touch-action:\s*none;/);
    assert.match(ruleBody(floatingCss, '.cgs-fw-titlebar'), /touch-action:\s*none;/);
    const coarse = mediaBlocks(studioCss, '(pointer: coarse)').join('\n');
    assert.match(ruleBody(coarse, '.split-divider::before'), /inset:\s*-8px;/);
  });

  it('keeps form fields at 16px or more on touch screens so iOS does not zoom on focus', () => {
    const coarse = mediaBlocks(studioCss, '(pointer: coarse)').join('\n');
    assert.match(coarse, /input,\s*select,\s*textarea\s*\{[^}]*font-size:\s*max\(16px, 1em\) !important;/);
  });

  it('shows the favourite star without hover on touch screens', () => {
    const noHover = mediaBlocks(studioCss, '(hover: none)').join('\n');
    assert.match(ruleBody(noHover, '.rail-fav-btn'), /opacity:\s*0\.68;/);
  });
});
