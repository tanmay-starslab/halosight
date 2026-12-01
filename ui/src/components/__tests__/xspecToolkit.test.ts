import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { LABS_HUB_CATALOG } from '../LabsHubModal';

const src = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

describe('XspecToolkitModal invariants and Dual-Engine wiring', () => {
  const modalSrc = src('components/XspecToolkitModal.ts');
  const mainSrc = src('main.ts');

  it('is registered in LABS_HUB_CATALOG and wired in main.ts ModalManager', () => {
    const entry = LABS_HUB_CATALOG.find((item) => item.id === 'xspec-toolkit');
    assert.ok(entry, 'xspec-toolkit entry missing from LABS_HUB_CATALOG');
    assert.equal(entry.actionKey, 'onOpenXspecToolkit');
    assert.equal(entry.category, 'high-energy');

    assert.match(mainSrc, /createLazyModal\(\s*'xspecToolkit'/);
    assert.match(mainSrc, /onOpenXspecToolkit:\s*\(\)\s*=>\s*openXspecToolkit\(\)/);
  });

  it('wires both /api/toolkits/xspec/run and Dual-Engine /api/toolkits/xspec/status endpoints', () => {
    assert.ok(modalSrc.includes('/api/toolkits/xspec/run'), 'Missing POST /api/toolkits/xspec/run call');
    assert.ok(modalSrc.includes('/api/toolkits/xspec/status'), 'Missing GET /api/toolkits/xspec/status call');
    assert.ok(modalSrc.includes('xspec_fit.xcm'), 'Missing xspec_fit.xcm export tab');
    assert.ok(modalSrc.includes('run_sherpa.py'), 'Missing run_sherpa.py export tab');
  });

  it('enforces WCAG 2.2 AA semantics, keyboard navigation, light theme, and finite-safe formatting', () => {
    assert.ok(modalSrc.includes('role="dialog"'), 'Missing dialog role');
    assert.ok(modalSrc.includes('aria-modal="true"'), 'Missing aria-modal="true"');
    assert.ok(modalSrc.includes('role="tablist"'), 'Missing script export tablist role');
    assert.ok(modalSrc.includes('aria-live="polite"'), 'Missing polite live status region');
    assert.ok(modalSrc.includes(':focus-visible'), 'Missing :focus-visible outline styles');
    assert.ok(modalSrc.includes('ArrowRight') && modalSrc.includes('ArrowLeft'), 'Missing keyboard tab navigation');
    assert.ok(modalSrc.includes("[data-theme='light']"), 'Missing light theme contrast styles');
    assert.ok(modalSrc.includes('safeFixed') && modalSrc.includes('safeExp'), 'Must use finite-safe formatters');
  });

  it('contains zero dot separators and zero raw LaTeX in canvas fillText()', () => {
    assert.ok(!modalSrc.includes('\u00b7'), 'Forbidden middle dot U+00B7 found');
    assert.ok(!modalSrc.includes('\u2022'), 'Forbidden bullet U+2022 found');
    const fillTextCalls = Array.from(modalSrc.matchAll(/\.fillText\(([^)]+)\)/g), (m) => m[1]);
    assert.ok(fillTextCalls.length > 0, 'Expected canvas fillText() calls for axes/legend');
    for (const arg of fillTextCalls) {
      assert.ok(!/\$[^$]+\$/.test(arg), `Raw LaTeX found in canvas fillText(): ${arg}`);
    }
  });
});
