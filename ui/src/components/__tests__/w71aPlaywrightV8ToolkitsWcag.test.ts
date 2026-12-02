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

describe('Wave 71A Playwright v8 WCAG 2.2 AA contrast fixes (Toolkits 31-36 + Galax/Halox)', () => {
  it('VoigtfitToolkitModal Light-theme .vf-tk-btn and .vf-tk-section use warm light surfaces >= 4.5:1', () => {
    const src = readSrc('components/VoigtfitToolkitModal.ts');

    const btnLight = src.match(/\[data-theme="light"\]\s+\.vf-tk-btn\s*\{([^}]*)\}/);
    assert.ok(btnLight, '[data-theme="light"] .vf-tk-btn override must exist');
    const btnBg = btnLight[1].match(/(?:^|[;\s])background:\s*(#[0-9a-fA-F]{6})/)?.[1];
    const btnFg = btnLight[1].match(/(?:^|[;\s])color:\s*(#[0-9a-fA-F]{6})/)?.[1];
    assert.ok(btnBg && btnFg, 'Light .vf-tk-btn must declare explicit hex background and color');
    assert.ok(
      contrastRatio(btnFg, btnBg) >= 4.5,
      `VoigtFit Light .vf-tk-btn ${btnFg} on ${btnBg} contrast ${contrastRatio(btnFg, btnBg).toFixed(2)} < 4.5`,
    );

    const sectionLight = src.match(/\[data-theme="light"\]\s+\.vf-tk-section\s*\{([^}]*)\}/);
    assert.ok(sectionLight, '[data-theme="light"] .vf-tk-section override must exist');
    const secBg = sectionLight[1].match(/(?:^|[;\s])background:\s*(#[0-9a-fA-F]{6})/)?.[1];
    assert.ok(secBg, 'Light .vf-tk-section must declare an explicit hex background');

    // Verify Light-theme primary (#111318) and secondary (#2c313c, #475569) text on .vf-tk-section
    for (const fg of ['#111318', '#2c313c', '#475569']) {
      const ratio = contrastRatio(fg, secBg);
      assert.ok(
        ratio >= 4.5,
        `VoigtFit Light .vf-tk-section ${fg} on ${secBg} contrast ${ratio.toFixed(2)} < 4.5`,
      );
    }

    const primaryLight = src.match(/\[data-theme="light"\]\s+\.vf-tk-btn\.primary\s*\{([^}]*)\}/);
    assert.ok(primaryLight, '[data-theme="light"] .vf-tk-btn.primary override must exist');
    const pBg = primaryLight[1].match(/(?:^|[;\s])background:\s*(#[0-9a-fA-F]{6})/)?.[1];
    const pFg = primaryLight[1].match(/(?:^|[;\s])color:\s*(#[0-9a-fA-F]{6})/)?.[1];
    assert.ok(pBg && pFg, 'Light .vf-tk-btn.primary must declare explicit hex background and color');
    assert.notEqual(pBg.toLowerCase(), '#0284c7', 'Light .vf-tk-btn.primary must not use #0284c7');
    assert.ok(
      contrastRatio(pFg, pBg) >= 4.5,
      `VoigtFit Light .vf-tk-btn.primary ${pFg} on ${pBg} contrast ${contrastRatio(pFg, pBg).toFixed(2)} < 4.5`,
    );
  });

  it('Toolkits 31-36, Galax, and Halox primary & active preset buttons meet WCAG AA >= 4.5:1 in Dark theme (no #0284c7)', () => {
    const targets: Array<{ file: string; selector: RegExp; label: string }> = [
      {
        file: 'components/PianistpyToolkitModal.ts',
        selector: /(?:^|\n)\s*\.hs-pianistpy-btn-primary\s*\{([^}]*)\}/g,
        label: 'PIANISTpy .hs-pianistpy-btn-primary',
      },
      {
        file: 'components/PianistpyToolkitModal.ts',
        selector: /(?:^|\n)\s*\.hs-pianistpy-btn-primary:hover\s*\{([^}]*)\}/g,
        label: 'PIANISTpy .hs-pianistpy-btn-primary:hover',
      },
      {
        file: 'components/LinetoolsToolkitModal.ts',
        selector: /(?:^|\n)\s*\.lt-tk-btn\.primary\s*\{([^}]*)\}/g,
        label: 'linetools .lt-tk-btn.primary',
      },
      {
        file: 'components/LinetoolsToolkitModal.ts',
        selector: /(?:^|\n)\s*\.lt-tk-btn\.primary:hover\s*\{([^}]*)\}/g,
        label: 'linetools .lt-tk-btn.primary:hover',
      },
      {
        file: 'components/VoigtfitToolkitModal.ts',
        selector: /(?:^|\n)\s*\.vf-tk-btn\.primary\s*\{([^}]*)\}/g,
        label: 'VoigtFit .vf-tk-btn.primary',
      },
      {
        file: 'components/VoigtfitToolkitModal.ts',
        selector: /(?:^|\n)\s*\.vf-tk-btn\.primary:hover\s*\{([^}]*)\}/g,
        label: 'VoigtFit .vf-tk-btn.primary:hover',
      },
      {
        file: 'components/MsaexpToolkitModal.ts',
        selector: /(?:^|\n)\s*\.msaexp-btn-primary\s*\{([^}]*)\}/g,
        label: 'msaexp .msaexp-btn-primary',
      },
      {
        file: 'components/MsaexpToolkitModal.ts',
        selector: /(?:^|\n)\s*\.msaexp-btn-primary:hover\s*\{([^}]*)\}/g,
        label: 'msaexp .msaexp-btn-primary:hover',
      },
      {
        file: 'components/MsaexpToolkitModal.ts',
        selector: /(?:^|\n)\s*\.msaexp-preset-btn\.active\s*\{([^}]*)\}/g,
        label: 'msaexp .msaexp-preset-btn.active',
      },
      {
        file: 'components/PyigmToolkitModal.ts',
        selector: /(?:^|\n)\s*\.pyigm-tk-btn\.primary\s*\{([^}]*)\}/g,
        label: 'pyigm .pyigm-tk-btn.primary',
      },
      {
        file: 'components/PyigmToolkitModal.ts',
        selector: /(?:^|\n)\s*\.pyigm-tk-btn\.primary:hover\s*\{([^}]*)\}/g,
        label: 'pyigm .pyigm-tk-btn.primary:hover',
      },
      {
        file: 'components/ThorToolkitModal.ts',
        selector: /(?:^|\n)\s*\.thor-btn-primary\s*\{([^}]*)\}/g,
        label: 'THOR .thor-btn-primary',
      },
      {
        file: 'components/ThorToolkitModal.ts',
        selector: /(?:^|\n)\s*\.thor-btn-primary:hover\s*\{([^}]*)\}/g,
        label: 'THOR .thor-btn-primary:hover',
      },
      {
        file: 'components/ThorToolkitModal.ts',
        selector: /(?:^|\n)\s*\.thor-preset-btn\.active\s*\{([^}]*)\}/g,
        label: 'THOR .thor-preset-btn.active',
      },
      {
        file: 'components/GalaxToolkitModal.ts',
        selector: /(?:^|\n)\s*\.galax-tk-btn\.primary\s*\{([^}]*)\}/g,
        label: 'Galax .galax-tk-btn.primary',
      },
      {
        file: 'components/GalaxToolkitModal.ts',
        selector: /(?:^|\n)\s*\.galax-tk-btn\.primary:hover\s*\{([^}]*)\}/g,
        label: 'Galax .galax-tk-btn.primary:hover',
      },
      {
        file: 'components/HaloxToolkitModal.ts',
        selector: /(?:^|\n)\s*\.halox-btn-primary\s*\{([^}]*)\}/g,
        label: 'Halox .halox-btn-primary',
      },
      {
        file: 'components/HaloxToolkitModal.ts',
        selector: /(?:^|\n)\s*\.halox-btn-primary:hover\s*\{([^}]*)\}/g,
        label: 'Halox .halox-btn-primary:hover',
      },
    ];

    for (const { file, selector, label } of targets) {
      const src = readSrc(file);
      const matches = Array.from(src.matchAll(selector));
      assert.ok(matches.length > 0, `${label} must be defined in ${file}`);
      for (const m of matches) {
        const block = m[1];
        const bg = block.match(/(?:^|[;\s])background:\s*(#[0-9a-fA-F]{6})/)?.[1];
        const fg = block.match(/(?:^|[;\s])color:\s*(#[0-9a-fA-F]{6})/)?.[1] ?? '#ffffff';
        assert.ok(bg, `${label} must define hex background`);
        assert.notEqual(bg.toLowerCase(), '#0284c7', `${label} must not use #0284c7 (4.10:1)`);
        const ratio = contrastRatio(fg, bg);
        assert.ok(
          ratio >= 4.5,
          `${label} ${fg} on ${bg} contrast ${ratio.toFixed(2)} < 4.5`,
        );
      }
    }
  });

  it('PIANISTpy and all Light-theme primary/active buttons use white text on >= 4.5:1 background', () => {
    // PIANISTpy specifically had [data-theme="light"] .hs-pianistpy-btn { color: #0f172a } overriding primary text
    const pianistSrc = readSrc('components/PianistpyToolkitModal.ts');
    const lightBtnIdx = pianistSrc.indexOf('[data-theme="light"] .hs-pianistpy-btn {');
    const lightPrimaryMatch = pianistSrc.match(/\[data-theme="light"\]\s+\.hs-pianistpy-btn-primary\s*\{([^}]*)\}/);
    assert.ok(lightPrimaryMatch, '[data-theme="light"] .hs-pianistpy-btn-primary override must exist');
    assert.ok(
      lightPrimaryMatch.index! > lightBtnIdx,
      'Light .hs-pianistpy-btn-primary must appear after Light .hs-pianistpy-btn to preserve white text',
    );
    const pBg = lightPrimaryMatch[1].match(/(?:^|[;\s])background:\s*(#[0-9a-fA-F]{6})/)?.[1];
    const pFg = lightPrimaryMatch[1].match(/(?:^|[;\s])color:\s*(#[0-9a-fA-F]{6})/)?.[1];
    assert.ok(pBg && pFg, 'Light .hs-pianistpy-btn-primary must specify hex background and color');
    assert.equal(pFg.toLowerCase(), '#ffffff', 'Light .hs-pianistpy-btn-primary must use #ffffff text');
    assert.ok(
      contrastRatio(pFg, pBg) >= 4.5,
      `PIANISTpy Light primary ${pFg} on ${pBg} contrast ${contrastRatio(pFg, pBg).toFixed(2)} < 4.5`,
    );

    const lightPrimaryTargets: Array<{ file: string; selector: RegExp; label: string }> = [
      {
        file: 'components/LinetoolsToolkitModal.ts',
        selector: /\[data-theme="light"\]\s+\.lt-tk-btn\.primary\s*\{([^}]*)\}/,
        label: 'linetools Light .lt-tk-btn.primary',
      },
      {
        file: 'components/MsaexpToolkitModal.ts',
        selector: /\[data-theme="light"\]\s+\.msaexp-preset-btn\.active\s*\{([^}]*)\}/,
        label: 'msaexp Light .msaexp-btn-primary / .msaexp-preset-btn.active',
      },
      {
        file: 'components/PyigmToolkitModal.ts',
        selector: /\[data-theme="light"\]\s+\.pyigm-tk-btn\.primary\s*\{([^}]*)\}/,
        label: 'pyigm Light .pyigm-tk-btn.primary',
      },
      {
        file: 'components/ThorToolkitModal.ts',
        selector: /\[data-theme="light"\]\s+\.thor-preset-btn\.active\s*\{([^}]*)\}/,
        label: 'THOR Light .thor-btn-primary / .thor-preset-btn.active',
      },
      {
        file: 'components/HaloxToolkitModal.ts',
        selector: /\[data-theme="light"\]\s+\.halox-btn-primary\s*\{([^}]*)\}/,
        label: 'Halox Light .halox-btn-primary',
      },
    ];

    for (const { file, selector, label } of lightPrimaryTargets) {
      const src = readSrc(file);
      const m = src.match(selector);
      assert.ok(m, `${label} must be defined in ${file}`);
      const bg = m[1].match(/(?:^|[;\s])background:\s*(#[0-9a-fA-F]{6})/)?.[1];
      const fg = m[1].match(/(?:^|[;\s])color:\s*(#[0-9a-fA-F]{6})/)?.[1];
      assert.ok(bg && fg, `${label} must specify hex background and color`);
      assert.notEqual(bg.toLowerCase(), '#0284c7', `${label} must not use #0284c7`);
      const ratio = contrastRatio(fg, bg);
      assert.ok(
        ratio >= 4.5,
        `${label} ${fg} on ${bg} contrast ${ratio.toFixed(2)} < 4.5`,
      );
    }
  });
});
