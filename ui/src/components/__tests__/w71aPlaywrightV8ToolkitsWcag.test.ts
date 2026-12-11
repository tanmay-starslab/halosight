import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { modalRules, type StyleRule } from '../../test/modalStyles';
import { VoigtfitToolkitModal } from '../VoigtfitToolkitModal';
import { PianistpyToolkitModal } from '../PianistpyToolkitModal';
import { LinetoolsToolkitModal } from '../LinetoolsToolkitModal';
import { MsaexpToolkitModal } from '../MsaexpToolkitModal';
import { PyigmToolkitModal } from '../PyigmToolkitModal';
import { ThorToolkitModal } from '../ThorToolkitModal';
import { GalaxToolkitModal } from '../GalaxToolkitModal';
import { HaloxToolkitModal } from '../HaloxToolkitModal';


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

const HEX = /^#[0-9a-fA-F]{6}$/;
const MODALS = {
  voigtfit: () => new VoigtfitToolkitModal(),
  pianistpy: () => new PianistpyToolkitModal(),
  linetools: () => new LinetoolsToolkitModal(),
  msaexp: () => new MsaexpToolkitModal(),
  pyigm: () => new PyigmToolkitModal(),
  thor: () => new ThorToolkitModal(),
  galax: () => new GalaxToolkitModal(),
  halox: () => new HaloxToolkitModal(),
};
type Name = keyof typeof MODALS;
const rulesOf = (name: Name): Promise<StyleRule[]> => modalRules(name, MODALS[name]);
/** Every declaration block the opened modal ships for exactly this selector. */
const blocks = (rules: StyleRule[], sel: string) => rules.filter((r) => r.selector === sel).map((r) => r.style);

describe('Wave 71A Playwright v8 WCAG 2.2 AA contrast fixes (Toolkits 31-36 + Galax/Halox), read from mounted modal stylesheets', () => {
  it('VoigtfitToolkitModal Light-theme .vf-tk-btn and .vf-tk-section use warm light surfaces >= 4.5:1', async () => {
    const rules = await rulesOf('voigtfit');
    const [btnLight] = blocks(rules, '[data-theme="light"] .vf-tk-btn');
    assert.ok(btnLight, '[data-theme="light"] .vf-tk-btn override must exist');
    assert.ok(HEX.test(btnLight.background) && HEX.test(btnLight.color), 'Light .vf-tk-btn must declare explicit hex background and color');
    assert.ok(contrastRatio(btnLight.color, btnLight.background) >= 4.5, `VoigtFit Light .vf-tk-btn contrast ${contrastRatio(btnLight.color, btnLight.background).toFixed(2)} < 4.5`);

    const [sectionLight] = blocks(rules, '[data-theme="light"] .vf-tk-section');
    assert.ok(sectionLight, '[data-theme="light"] .vf-tk-section override must exist');
    assert.ok(HEX.test(sectionLight.background), 'Light .vf-tk-section must declare an explicit hex background');
    for (const fg of ['#111318', '#2c313c', '#475569']) {
      const ratio = contrastRatio(fg, sectionLight.background);
      assert.ok(ratio >= 4.5, `VoigtFit Light .vf-tk-section ${fg} on ${sectionLight.background} contrast ${ratio.toFixed(2)} < 4.5`);
    }

    const [primaryLight] = blocks(rules, '[data-theme="light"] .vf-tk-btn.primary');
    assert.ok(primaryLight, '[data-theme="light"] .vf-tk-btn.primary override must exist');
    assert.ok(HEX.test(primaryLight.background) && HEX.test(primaryLight.color), 'Light primary must declare explicit hex background and color');
    assert.notEqual(primaryLight.background.toLowerCase(), '#0284c7', 'Light .vf-tk-btn.primary must not use #0284c7');
    assert.ok(contrastRatio(primaryLight.color, primaryLight.background) >= 4.5, 'Light .vf-tk-btn.primary contrast >= 4.5');
  });

  it('Toolkits 31-36, Galax, and Halox primary & active preset buttons meet WCAG AA >= 4.5:1 in Dark theme (no #0284c7)', async () => {
    const targets: Array<[Name, string]> = [
      ['pianistpy', '.hs-pianistpy-btn-primary'],
      ['pianistpy', '.hs-pianistpy-btn-primary:hover'],
      ['linetools', '.lt-tk-btn.primary'],
      ['linetools', '.lt-tk-btn.primary:hover'],
      ['voigtfit', '.vf-tk-btn.primary'],
      ['voigtfit', '.vf-tk-btn.primary:hover'],
      ['msaexp', '.msaexp-btn-primary'],
      ['msaexp', '.msaexp-btn-primary:hover'],
      ['msaexp', '.msaexp-preset-btn.active'],
      ['pyigm', '.pyigm-tk-btn.primary'],
      ['pyigm', '.pyigm-tk-btn.primary:hover'],
      ['thor', '.thor-btn-primary'],
      ['thor', '.thor-btn-primary:hover'],
      ['thor', '.thor-preset-btn.active'],
      ['galax', '.galax-tk-btn.primary'],
      ['galax', '.galax-tk-btn.primary:hover'],
      ['halox', '.halox-btn-primary'],
      ['halox', '.halox-btn-primary:hover'],
    ];
    for (const [name, sel] of targets) {
      const found = blocks(await rulesOf(name), sel);
      assert.ok(found.length > 0, `${sel} must be defined by ${name}`);
      for (const st of found) {
        const bg = st.background;
        const fg = HEX.test(st.color) ? st.color : '#ffffff';
        assert.ok(HEX.test(bg), `${sel} must define hex background`);
        assert.notEqual(bg.toLowerCase(), '#0284c7', `${sel} must not use #0284c7 (4.10:1)`);
        assert.ok(contrastRatio(fg, bg) >= 4.5, `${sel} ${fg} on ${bg} contrast ${contrastRatio(fg, bg).toFixed(2)} < 4.5`);
      }
    }
  });

  it('PIANISTpy and all Light-theme primary/active buttons use white text on >= 4.5:1 background', async () => {
    const pianist = await rulesOf('pianistpy');
    const lightBtnIdx = pianist.findIndex((r) => r.selector === '[data-theme="light"] .hs-pianistpy-btn');
    const lightPrimaryIdx = pianist.findIndex((r) => r.selector === '[data-theme="light"] .hs-pianistpy-btn-primary');
    assert.ok(lightPrimaryIdx >= 0, '[data-theme="light"] .hs-pianistpy-btn-primary override must exist');
    assert.ok(lightPrimaryIdx > lightBtnIdx, 'Light primary must follow Light .hs-pianistpy-btn to preserve white text');
    const p = pianist[lightPrimaryIdx].style;
    assert.ok(HEX.test(p.background) && HEX.test(p.color), 'Light primary must specify hex background and color');
    assert.equal(p.color.toLowerCase(), '#ffffff', 'Light .hs-pianistpy-btn-primary must use #ffffff text');
    assert.ok(contrastRatio(p.color, p.background) >= 4.5, 'PIANISTpy Light primary contrast >= 4.5');

    const targets: Array<[Name, string]> = [
      ['linetools', '[data-theme="light"] .lt-tk-btn.primary'],
      ['msaexp', '[data-theme="light"] .msaexp-preset-btn.active'],
      ['pyigm', '[data-theme="light"] .pyigm-tk-btn.primary'],
      ['thor', '[data-theme="light"] .thor-preset-btn.active'],
      ['halox', '[data-theme="light"] .halox-btn-primary'],
    ];
    for (const [name, sel] of targets) {
      const [st] = blocks(await rulesOf(name), sel);
      assert.ok(st, `${sel} must be defined by ${name}`);
      assert.ok(HEX.test(st.background) && HEX.test(st.color), `${sel} must specify hex background and color`);
      assert.notEqual(st.background.toLowerCase(), '#0284c7', `${sel} must not use #0284c7`);
      assert.ok(contrastRatio(st.color, st.background) >= 4.5, `${sel} ${st.color} on ${st.background} contrast < 4.5`);
    }
  });
});
