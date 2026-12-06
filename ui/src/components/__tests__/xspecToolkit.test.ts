import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { LABS_HUB_CATALOG } from '../LabsHubModal';
import { generateCanonicalDeckPreview, getToolkitById, normalizeToolkitId } from '../../lib/toolkitRegistry';
import { parseToolkitFromSearch } from '../../state/workspaceRouter';

const src = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

describe('XspecToolkitModal invariants and Dual-Engine wiring', () => {
  const modalSrc = src('components/XspecToolkitModal.ts');
  const mainSrc = src('main.ts');

  it('is registered in LABS_HUB_CATALOG, toolkitRegistry, and main.ts deep-link / pop-out wiring', () => {
    const entry = LABS_HUB_CATALOG.find((item) => item.id === 'xspec-toolkit');
    assert.ok(entry, 'xspec-toolkit entry missing from LABS_HUB_CATALOG');
    assert.equal(entry.actionKey, 'onOpenXspecToolkit');
    assert.equal(entry.category, 'high-energy');

    const spec = getToolkitById('xspec');
    assert.ok(spec, 'xspec entry missing from toolkitRegistry');
    assert.equal(spec.deepLinkLabId, 'xspec-toolkit');
    assert.equal(spec.supportsPopout, true);
    assert.equal(normalizeToolkitId('sherpa'), 'xspec');
    assert.equal(normalizeToolkitId('xspec-toolkit'), 'xspec');
    assert.equal(parseToolkitFromSearch('?toolkit=xspec'), 'xspec');
    assert.equal(parseToolkitFromSearch('?toolkit=sherpa'), 'xspec');

    const preview = generateCanonicalDeckPreview(spec, { objectName: 'NGC-4151', redshift: 0.0033 });
    assert.ok(preview.includes('xspec_fit.xcm'));
    assert.ok(preview.includes('NGC-4151'));

    assert.match(mainSrc, /createLazyModal\(\s*'xspecToolkit'/);
    assert.match(mainSrc, /onOpenXspecToolkit:\s*\(\)\s*=>\s*openXspecToolkit\(\)/);
    assert.match(mainSrc, /case 'xspec-toolkit':[\s\S]*openXspecToolkit\(\)/);
  });

  it('wires both /api/toolkits/xspec/run and Dual-Engine /api/toolkits/xspec/status endpoints', () => {
    assert.ok(modalSrc.includes('/api/toolkits/xspec/run'), 'Missing POST /api/toolkits/xspec/run call');
    assert.ok(modalSrc.includes('/api/toolkits/xspec/status'), 'Missing GET /api/toolkits/xspec/status call');
    assert.ok(modalSrc.includes('xspec_fit.xcm'), 'Missing xspec_fit.xcm export tab');
    assert.ok(modalSrc.includes('run_sherpa.py'), 'Missing run_sherpa.py export tab');
  });

  it('uses AbortController, request generation guard, close/destroy abort, and input sync on selector change', () => {
    assert.ok(modalSrc.includes('new AbortController()'), 'Missing AbortController for in-flight fetch cancellation');
    assert.ok(modalSrc.includes('requestGen'), 'Missing monotonic request generation guard');
    assert.ok(modalSrc.includes('this.runAbortController?.abort()'), 'Missing runAbortController abort');
    assert.ok(modalSrc.includes('this.bridgeAbortController?.abort()'), 'Missing bridgeAbortController abort');
    assert.ok(!modalSrc.includes('if (this.loading) return;'), 'Stale loading early-return drop must be removed');
    assert.match(
      modalSrc,
      /instSel\?\.addEventListener\('change',\s*\(\)\s*=>\s*\{[\s\S]*?this\.readInputsIntoState\(\)/,
      'instSel change handler must sync edited inputs before rerunning',
    );
    assert.match(
      modalSrc,
      /statSel\?\.addEventListener\('change',\s*\(\)\s*=>\s*\{[\s\S]*?this\.readInputsIntoState\(\)/,
      'statSel change handler must sync edited inputs before rerunning',
    );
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

  it('supports Wave 3F X-ray spectrum upload, honest provenance, 1-click install, upstream run, and CSV/JSON export', () => {
    assert.ok(modalSrc.includes('TOOLKIT_UPLOAD_ACCEPT'), 'missing TOOLKIT_UPLOAD_ACCEPT');
    assert.ok(modalSrc.includes('parseUploadedToolkitFile'), 'missing parseUploadedToolkitFile');
    assert.ok(modalSrc.includes('type="file"'), 'missing file input');
    assert.ok(modalSrc.includes('observed_counts_per_s_kev'), 'missing observed_counts_per_s_kev wiring');
    assert.ok(modalSrc.includes('formatEngineProvenance'), 'missing formatEngineProvenance');
    assert.ok(modalSrc.includes('triggerToolkitEnvInstall'), 'missing triggerToolkitEnvInstall');
    assert.ok(modalSrc.includes('Analytical Preview'), 'missing Analytical Preview');
    assert.ok(modalSrc.includes('Real Upstream'), 'missing Real Upstream');
    assert.ok(modalSrc.includes('/api/upstream/run'), 'missing upstream run wiring');
    assert.ok(modalSrc.includes('exportToolkitCsv'), 'missing CSV export');
    assert.ok(modalSrc.includes('exportToolkitJson'), 'missing JSON export');
  });
});
