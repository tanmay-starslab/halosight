import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { resolveLabsHubRestoreFocusTarget, type FocusRestoreCandidate } from '../LabsHubModal';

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

describe('Wave 68C Playwright v5 WCAG 2.2 AA contrast fixes', () => {
  it('XspecToolkitModal dark-theme primary CTA and active tab meet WCAG AA >= 4.5:1', () => {
    const src = readSrc('components/XspecToolkitModal.ts');

    const primaryMatch = src.match(/\.xspec-btn-primary\s*\{([^}]*)\}/);
    const activeTabMatch = src.match(/\.xspec-tab\.active\s*\{([^}]*)\}/);
    const lightOverrideMatch = src.match(
      /\[data-theme='light'\]\s+\.xspec-btn-primary,\s*\[data-theme='light'\]\s+\.xspec-tab\.active\s*\{([^}]*)\}/,
    );

    assert.ok(primaryMatch, '.xspec-btn-primary rule must exist');
    assert.ok(activeTabMatch, '.xspec-tab.active rule must exist');
    assert.ok(lightOverrideMatch, 'Light theme override for .xspec-btn-primary and .xspec-tab.active must exist');

    for (const [name, block] of [
      ['.xspec-btn-primary', primaryMatch[1]],
      ['.xspec-tab.active', activeTabMatch[1]],
    ] as const) {
      const colorMatch = block.match(/(?:^|[;\s])color:\s*(#[0-9a-fA-F]{6})/);
      assert.ok(colorMatch, `${name} must declare an explicit hex color`);
      const fg = colorMatch[1];
      const darkAccents = ['#60a5fa', '#e4e4e7', '#dca843', '#34d399', '#a78bfa', '#d4d4d8'];
      for (const bg of darkAccents) {
        const ratio = contrastRatio(fg, bg);
        assert.ok(
          ratio >= 4.5,
          `${name} Dark theme ${fg} on ${bg} contrast ${ratio.toFixed(2)} < 4.5`,
        );
      }
    }

    const lightBg = lightOverrideMatch[1].match(/(?:^|[;\s])background:\s*(#[0-9a-fA-F]{6})/)?.[1];
    const lightFg = lightOverrideMatch[1].match(/(?:^|[;\s])color:\s*(#[0-9a-fA-F]{6})/)?.[1];
    assert.ok(lightBg && lightFg, 'Light override must define hex background and color');
    assert.ok(
      contrastRatio(lightFg, lightBg) >= 4.5,
      `Xspec Light override ${lightFg} on ${lightBg} must be >= 4.5:1`,
    );
  });

  it('HalotoolsToolkitModal Light-theme ready badge meets WCAG AA >= 4.5:1 on #f3f3ef', () => {
    const src = readSrc('components/HalotoolsToolkitModal.ts');
    const lightBadge = src.match(/\[data-theme=["']light["']\]\s+\.ht-badge\.ready\s*\{([^}]*)\}/);
    assert.ok(lightBadge, '[data-theme="light"] .ht-badge.ready override must exist');

    const fg = lightBadge[1].match(/(?:^|[;\s])color:\s*(#[0-9a-fA-F]{6})/)?.[1];
    assert.ok(fg, 'Light .ht-badge.ready must specify a hex foreground color');

    const ratio = contrastRatio(fg, '#f3f3ef');
    assert.ok(
      ratio >= 4.5,
      `Halotools Light .ht-badge.ready ${fg} on #f3f3ef contrast ${ratio.toFixed(2)} < 4.5`,
    );
  });

  it('GizmoFire, PyNeb, Galfit, and EnzoGrackle primary buttons use >= 4.5:1 backgrounds (no #0284c7)', () => {
    const targets: Array<{ file: string; selector: RegExp; label: string }> = [
      {
        file: 'components/GizmoFireToolkitModal.ts',
        selector: /\.gizmo-fire-btn-primary\s*\{([^}]*)\}/g,
        label: 'GizmoFire .gizmo-fire-btn-primary',
      },
      {
        file: 'components/PynebToolkitModal.ts',
        selector: /\.pyneb-btn-primary\s*\{([^}]*)\}/g,
        label: 'PyNeb .pyneb-btn-primary',
      },
      {
        file: 'components/GalfitToolkitModal.ts',
        selector: /\.gf-btn-primary\s*\{([^}]*)\}/g,
        label: 'Galfit .gf-btn-primary',
      },
      {
        file: 'styles/enzo-grackle-toolkit-modal.css',
        selector: /\.enzo-btn-primary\s*\{([^}]*)\}/g,
        label: 'EnzoGrackle .enzo-btn-primary',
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

    // Verify hover #075985 also meets WCAG AA
    assert.ok(contrastRatio('#ffffff', '#075985') >= 4.5, '#ffffff on #075985 must be >= 4.5:1');
  });
});

describe('Wave 68C LabsHubModal Escape focus restoration', () => {
  it('suppresses opener focus restoration on modal/floating handoffs while restoring focus on normal Escape/close', () => {
    const src = readSrc('components/LabsHubModal.ts');
    const handoffMatches = src.match(/this\.close\(\{\s*silent:\s*true,\s*restoreFocus:\s*false\s*\}\)/g) ?? [];
    assert.ok(
      handoffMatches.length >= 6,
      `Expected all 6 handoff paths (openBackendSettings, 2x float-toolkit, open-toolkit, lab card, mission card) to pass restoreFocus: false; found ${handoffMatches.length}`,
    );
    assert.ok(
      src.includes('resolveLabsHubRestoreFocusTarget('),
      'Normal Escape/close dismissal must still resolve a safe visible restore-focus target',
    );
  });

  it('resolveLabsHubRestoreFocusTarget returns a visible non-body trigger and never falls back to <body>', () => {
    const makeEl = (overrides: Partial<FocusRestoreCandidate> = {}): FocusRestoreCandidate => ({
      isConnected: true,
      hidden: false,
      tagName: 'BUTTON',
      focus: () => {},
      ...overrides,
    });

    const openerBtn = makeEl({ tagName: 'BUTTON' });
    const allLabsBtn = makeEl({ tagName: 'BUTTON' });
    const bodyEl = makeEl({ tagName: 'BODY' });
    const hiddenCard = makeEl({ hidden: true });
    const detachedBtn = makeEl({ isConnected: false });

    // Valid opener is preferred
    assert.equal(resolveLabsHubRestoreFocusTarget(openerBtn, allLabsBtn), openerBtn);

    // Body opener falls back to visible All Labs trigger
    assert.equal(resolveLabsHubRestoreFocusTarget(bodyEl, allLabsBtn), allLabsBtn);

    // Hidden or detached opener falls back to visible All Labs trigger
    assert.equal(resolveLabsHubRestoreFocusTarget(hiddenCard, allLabsBtn), allLabsBtn);
    assert.equal(resolveLabsHubRestoreFocusTarget(detachedBtn, allLabsBtn), allLabsBtn);

    // Opener inside the closing modal falls back to external trigger
    assert.equal(
      resolveLabsHubRestoreFocusTarget(openerBtn, allLabsBtn, (el) => el === openerBtn),
      allLabsBtn,
    );

    // Invisible opener falls back to visible trigger
    assert.equal(
      resolveLabsHubRestoreFocusTarget(openerBtn, allLabsBtn, undefined, (el) => el === allLabsBtn),
      allLabsBtn,
    );

    // Never returns <body> even when fallback is missing
    assert.equal(resolveLabsHubRestoreFocusTarget(bodyEl, null), null);
  });
});
