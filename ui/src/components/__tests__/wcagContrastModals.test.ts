import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

const readSrc = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(fgHex: string, bgHex: string): number {
  const l1 = relativeLuminance(fgHex);
  const l2 = relativeLuminance(bgHex);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

describe('WCAG 2.1 contrast fixes across PhoebeToolkitModal, JwstNebularModal, and VoigtLabModal', () => {
  it('uses theme-aware surfaces and text on PHOEBE script/BibTeX <pre> blocks and KPI cards', () => {
    const src = readSrc('components/PhoebeToolkitModal.ts');

    const scriptPreMatch = src.match(/<pre id="phoebe-script-pre"[^>]*>/);
    const bibtexPreMatch = src.match(/<pre id="phoebe-bibtex-pre"[^>]*>/);
    assert.ok(scriptPreMatch, '#phoebe-script-pre must exist');
    assert.ok(bibtexPreMatch, '#phoebe-bibtex-pre must exist');

    for (const tag of [scriptPreMatch[0], bibtexPreMatch[0]]) {
      assert.ok(
        !tag.includes('#0b1120'),
        `<pre> block must not hardcode dark #0b1120 background: ${tag}`,
      );
      assert.ok(
        tag.includes('background:var(--bg-elevated, var(--bg-subtle));'),
        `<pre> block must use theme-aware background token: ${tag}`,
      );
      assert.ok(
        tag.includes('color:var(--text-primary);'),
        `<pre> block must set theme-aware text color: ${tag}`,
      );
      assert.ok(
        tag.includes('border:1px solid var(--border-hairline);'),
        `<pre> block must set theme-aware hairline border: ${tag}`,
      );
    }

    assert.ok(
      !src.includes('rgba(15,23,42,0.75)'),
      'PHOEBE KPI cards must not hardcode dark rgba(15,23,42,0.75)',
    );
    assert.match(
      src,
      /kpiGrid\.innerHTML\s*=[\s\S]*background:var\(--bg-elevated, var\(--bg-subtle\)\);border:1px solid var\(--border-hairline\);/,
      'PHOEBE KPI cards must use theme-aware background and border tokens',
    );
  });

  it('provides >= 4.5:1 WCAG AA contrast on JwstNebularModal primary button and active tab in Dark and Light themes', () => {
    const src = readSrc('components/JwstNebularModal.ts');
    const css = readSrc('styles/studio.css');

    assert.match(
      src,
      /\.jwst-neb-btn\.primary\s*\{[^}]*color:\s*var\(--text-on-accent,\s*#0b0f19\);/s,
      '.jwst-neb-btn.primary must use dark foreground on light --accent in Dark theme',
    );
    assert.match(
      src,
      /\[data-theme='light'\]\s+\.jwst-neb-btn\.primary\s*\{[^}]*color:\s*#ffffff;/s,
      '.jwst-neb-btn.primary must use #ffffff foreground in Light theme',
    );
    assert.match(
      src,
      /\.jwst-neb-tab\.active\s*\{[^}]*color:\s*var\(--text-on-accent,\s*#0b0f19\);/s,
      '.jwst-neb-tab.active must use dark foreground on light --accent in Dark theme',
    );
    assert.match(
      src,
      /\[data-theme='light'\]\s+\.jwst-neb-tab\.active\s*\{[^}]*color:\s*#ffffff;/s,
      '.jwst-neb-tab.active must use #ffffff foreground in Light theme',
    );

    const darkAccentMatch = css.match(/:root,\s*\[data-theme='dark'\]\s*\{[\s\S]*?--accent:\s*(#[0-9a-fA-F]{6});/);
    const lightAccentMatch = css.match(/\[data-theme='light'\]\s*\{[\s\S]*?--accent:\s*(#[0-9a-fA-F]{6});/);
    assert.ok(darkAccentMatch && lightAccentMatch, 'studio.css must define --accent for dark and light themes');

    assert.ok(
      contrastRatio('#0b0f19', darkAccentMatch[1]) >= 4.5,
      `Dark theme accent contrast must be >= 4.5:1 (got ${contrastRatio('#0b0f19', darkAccentMatch[1]).toFixed(2)})`,
    );
    assert.ok(
      contrastRatio('#ffffff', lightAccentMatch[1]) >= 4.5,
      `Light theme accent contrast must be >= 4.5:1 (got ${contrastRatio('#ffffff', lightAccentMatch[1]).toFixed(2)})`,
    );
  });

  it('uses #0b0f19 in Dark theme and #ffffff in Light theme for VoigtLabModal .vl-comp-badge with >= 4.5:1 contrast', () => {
    const src = readSrc('components/VoigtLabModal.ts');
    const css = readSrc('styles/voigt-lab-modal.css');

    assert.match(
      css,
      /\.vl-comp-badge\s*\{[^}]*color:\s*#0b0f19;/s,
      '.vl-comp-badge must use #0b0f19 text in Dark theme',
    );
    assert.match(
      css,
      /\[data-theme='light'\]\s+\.vl-comp-badge\s*\{\s*color:\s*#ffffff;\s*\}/s,
      '.vl-comp-badge must use #ffffff text in Light theme',
    );

    const darkBlock = src.match(/const COMP_COLORS_DARK\s*=\s*\[([\s\S]*?)\];/);
    const lightBlock = src.match(/const COMP_COLORS_LIGHT\s*=\s*\[([\s\S]*?)\];/);
    const cvdBlock = src.match(/const COMP_COLORS_CVD\s*=\s*\[([\s\S]*?)\];/);
    assert.ok(darkBlock && lightBlock && cvdBlock, 'COMP_COLORS_DARK, COMP_COLORS_LIGHT, and COMP_COLORS_CVD must exist');

    const darkColors = darkBlock[1].match(/#[0-9a-fA-F]{6}/g) ?? [];
    const lightColors = lightBlock[1].match(/#[0-9a-fA-F]{6}/g) ?? [];
    const cvdColors = cvdBlock[1].match(/#[0-9a-fA-F]{6}/g) ?? [];
    assert.ok(darkColors.length >= 6 && lightColors.length >= 6 && cvdColors.length >= 6);

    assert.match(
      src,
      /badgeForegroundForHex\(color\)/,
      'VoigtLabModal must compute per-swatch badge foreground color for CVD/theme palettes',
    );

    const pickFg = (bg: string): '#0b0f19' | '#ffffff' =>
      contrastRatio('#0b0f19', bg) >= contrastRatio('#ffffff', bg) ? '#0b0f19' : '#ffffff';

    for (const bg of darkColors) {
      const ratio = contrastRatio('#0b0f19', bg);
      assert.ok(ratio >= 4.5, `Dark badge #0b0f19 on ${bg} contrast ${ratio.toFixed(2)} < 4.5`);
    }
    for (const bg of lightColors) {
      const ratio = contrastRatio('#ffffff', bg);
      assert.ok(ratio >= 4.5, `Light badge #ffffff on ${bg} contrast ${ratio.toFixed(2)} < 4.5`);
    }
    for (const bg of cvdColors) {
      const fg = pickFg(bg);
      const ratio = contrastRatio(fg, bg);
      assert.ok(ratio >= 4.5, `CVD badge ${fg} on ${bg} contrast ${ratio.toFixed(2)} < 4.5`);
    }
  });
});
