import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { LABS_HUB_CATALOG } from '../LabsHubModal';
import { getToolkitById, normalizeToolkitId } from '../../lib/toolkitRegistry';

const readUi = (rel: string): string => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

describe('PynebToolkitModal registration, Dual-Engine wiring, and WCAG 2.2 AA invariants', () => {
  it('is registered in LABS_HUB_CATALOG and lazily wired in main.ts', () => {
    const entry = LABS_HUB_CATALOG.find((e) => e.id === 'pyneb-toolkit');
    assert.ok(entry, 'pyneb-toolkit entry missing from LABS_HUB_CATALOG');
    assert.equal(entry.actionKey, 'onOpenPynebToolkit');
    assert.equal(entry.category, 'galaxy-ism');

    const mainSrc = readUi('main.ts');
    assert.match(mainSrc, /createLazyModal\(\s*'pynebToolkit'/);
    assert.match(mainSrc, /import\('\.\/components\/PynebToolkitModal'\)/);
    assert.match(mainSrc, /onOpenPynebToolkit:\s*\(\)\s*=>\s*openPynebToolkit\(\)/);
  });

  it('wires both Dual-Engine API endpoints and engine mode options', () => {
    const src = readUi('components/PynebToolkitModal.ts');
    assert.match(src, /\/api\/toolkits\/pyneb\/status/);
    assert.match(src, /\/api\/toolkits\/pyneb\/run/);
    assert.match(src, /value="native_rust"/);
    assert.match(src, /value="external_pyneb"/);
    assert.match(src, /external_engine_note/);
  });

  it('satisfies WCAG 2.2 AA ARIA, focus-visible, finite-safe formatting, and zero forbidden chars', () => {
    const src = readUi('components/PynebToolkitModal.ts');
    assert.equal(src.includes('\u00b7'), false, 'Forbidden middle dot U+00B7 found');
    assert.equal(src.includes('\u2022'), false, 'Forbidden bullet U+2022 found');
    assert.match(src, /setAttribute\('role',\s*'dialog'\)/);
    assert.match(src, /setAttribute\('aria-modal',\s*'true'\)/);
    assert.match(src, /role="tablist"/);
    assert.match(src, /role="tab"/);
    assert.match(src, /aria-selected=/);
    assert.match(src, /:focus-visible/);
    assert.match(src, /import \{ safeFixed \} from '\.\.\/utils\/safeFormat'/);

    // Ensure no raw LaTeX $...$ in canvas fillText calls
    const fillTextCalls = src.match(/fillText\([^)]*\)/g) ?? [];
    assert.ok(fillTextCalls.length > 0, 'Expected canvas fillText calls');
    for (const call of fillTextCalls) {
      assert.equal(/\$[^$]+\$/.test(call), false, `Raw LaTeX in fillText: ${call}`);
    }
  });

  it('registers ?toolkit=pyneb pop-out parity and guards in-flight fetches with AbortController', () => {
    const spec = getToolkitById('pyneb');
    assert.ok(spec, 'pyneb toolkit spec missing from toolkitRegistry');
    assert.equal(spec.supportsPopout, true);
    assert.equal(spec.deepLinkLabId, 'pyneb-toolkit');
    assert.equal(normalizeToolkitId('pyneb-toolkit'), 'pyneb');

    const mainSrc = readUi('main.ts');
    assert.match(mainSrc, /case 'pyneb-toolkit':\s*case 'pyneb':\s*openPynebToolkit\(\);/);

    const modalSrc = readUi('components/PynebToolkitModal.ts');
    assert.match(modalSrc, /new AbortController\(\)/);
    assert.match(modalSrc, /this\.runRequestGen/);
    assert.match(modalSrc, /this\.statusRequestGen/);
    assert.match(modalSrc, /this\.runAbortController\.abort\(\)/);
    assert.match(modalSrc, /this\.statusAbortController\.abort\(\)/);
  });
});
