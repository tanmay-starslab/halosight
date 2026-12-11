import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { withDom } from '../../test/domHarness';
import { modalRules } from '../../test/modalStyles';
import { PhoebeToolkitModal } from '../PhoebeToolkitModal';
import { JwstNebularModal } from '../JwstNebularModal';
import { VoigtLabModal, badgeForegroundForHex } from '../VoigtLabModal';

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
  it('uses theme-aware surfaces and text on mounted PHOEBE script/BibTeX <pre> blocks and KPI cards', async () => {
    await withDom(async () => {
      const m = new PhoebeToolkitModal();
      m.open();
      await new Promise((r) => setTimeout(r, 20));
      const root = document.body;
      for (const id of ['phoebe-script-pre', 'phoebe-bibtex-pre']) {
        const pre = root.querySelector<HTMLElement>(`#${id}`);
        assert.ok(pre, `#${id} must exist`);
        const css = (pre.getAttribute('style') ?? '').replace(/\s+/g, '');
        assert.ok(!css.includes('#0b1120'), `${id} must not hardcode dark #0b1120 background`);
        assert.ok(css.includes('background:var(--bg-elevated,var(--bg-subtle));'), `${id} must use theme-aware background token`);
        assert.ok(css.includes('color:var(--text-primary);'), `${id} must set theme-aware text color`);
        assert.ok(css.includes('border:1px solid var(--border-hairline);'.replace(/\s+/g, '')) , `${id} must set theme-aware hairline border`);
      }
      m.close({ silent: true });
    });
    // KPI cards only render from a solver result, which needs a backend response.
    const src = readSrc('components/PhoebeToolkitModal.ts');
    assert.ok(!src.includes('rgba(15,23,42,0.75)'), 'PHOEBE KPI cards must not hardcode dark rgba(15,23,42,0.75)');
    assert.match(
      src,
      /kpiGrid\.innerHTML\s*=[\s\S]*background:var\(--bg-elevated, var\(--bg-subtle\)\);border:1px solid var\(--border-hairline\);/,
      'PHOEBE KPI cards must use theme-aware background and border tokens',
    );
  });

  it('provides >= 4.5:1 WCAG AA contrast on JwstNebularModal primary button and active tab in Dark and Light themes', async () => {
    const studio = readSrc('styles/studio.css');
    const rules = await modalRules('jwst', () => new JwstNebularModal(), studio);
    const color = (sel: string) => rules.filter((r) => r.selector === sel).map((r) => r.style.color);
    assert.ok(color('.jwst-neb-btn.primary').includes('var(--text-on-accent, #0b0f19)'), '.jwst-neb-btn.primary uses dark foreground on light --accent in Dark theme');
    assert.ok(color('[data-theme="light"] .jwst-neb-btn.primary').includes('#ffffff'), '.jwst-neb-btn.primary uses #ffffff in Light theme');
    assert.ok(color('.jwst-neb-tab.active').includes('var(--text-on-accent, #0b0f19)'), '.jwst-neb-tab.active uses dark foreground in Dark theme');
    assert.ok(color('[data-theme="light"] .jwst-neb-tab.active').includes('#ffffff'), '.jwst-neb-tab.active uses #ffffff in Light theme');

    const accent = (sel: string) => rules.filter((r) => r.selector === sel).map((r) => r.style.getPropertyValue('--accent')).find((v) => /^#[0-9a-fA-F]{6}$/.test(v));
    const darkAccent = accent(':root') ?? accent('[data-theme="dark"]');
    const lightAccent = accent('[data-theme="light"]');
    assert.ok(darkAccent && lightAccent, 'studio.css must define --accent for dark and light themes');
    assert.ok(contrastRatio('#0b0f19', darkAccent) >= 4.5, `Dark theme accent contrast ${contrastRatio('#0b0f19', darkAccent).toFixed(2)} < 4.5`);
    assert.ok(contrastRatio('#ffffff', lightAccent) >= 4.5, `Light theme accent contrast ${contrastRatio('#ffffff', lightAccent).toFixed(2)} < 4.5`);
  });

  it('uses #0b0f19 in Dark theme and #ffffff in Light theme for VoigtLabModal .vl-comp-badge with >= 4.5:1 contrast', async () => {
    const src = readSrc('components/VoigtLabModal.ts');
    const rules = await modalRules('voigtlab', () => new VoigtLabModal(), readSrc('styles/voigt-lab-modal.css'));
    const badge = (sel: string) => rules.filter((r) => r.selector === sel).map((r) => r.style.color);
    assert.ok(badge('.vl-comp-badge').includes('#0b0f19'), '.vl-comp-badge must use #0b0f19 text in Dark theme');
    assert.ok(badge('[data-theme="light"] .vl-comp-badge').includes('#ffffff'), '.vl-comp-badge must use #ffffff text in Light theme');

    const darkBlock = src.match(/const COMP_COLORS_DARK\s*=\s*\[([\s\S]*?)\];/);
    const lightBlock = src.match(/const COMP_COLORS_LIGHT\s*=\s*\[([\s\S]*?)\];/);
    const cvdBlock = src.match(/const COMP_COLORS_CVD\s*=\s*\[([\s\S]*?)\];/);
    assert.ok(darkBlock && lightBlock && cvdBlock, 'COMP_COLORS_DARK, COMP_COLORS_LIGHT, and COMP_COLORS_CVD must exist');

    const darkColors = darkBlock[1].match(/#[0-9a-fA-F]{6}/g) ?? [];
    const lightColors = lightBlock[1].match(/#[0-9a-fA-F]{6}/g) ?? [];
    const cvdColors = cvdBlock[1].match(/#[0-9a-fA-F]{6}/g) ?? [];
    assert.ok(darkColors.length >= 6 && lightColors.length >= 6 && cvdColors.length >= 6);

    // The palettes are module-private and only reach the DOM after a fit, so they are read from source;
    // the foreground the modal really picks is the exported function.
    assert.match(src, /badgeForegroundForHex\(color\)/, 'VoigtLabModal must compute per-swatch badge foreground color for CVD/theme palettes');
    for (const bg of [...darkColors, ...lightColors, ...cvdColors]) {
      const picked = badgeForegroundForHex(bg);
      assert.ok(contrastRatio(picked, bg) >= 4.5, `badgeForegroundForHex(${bg}) = ${picked} contrast < 4.5`);
    }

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
