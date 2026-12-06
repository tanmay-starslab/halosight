import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { LABS_HUB_CATALOG } from '../LabsHubModal';

const readUi = (rel: string): string => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

describe('UpstreamRtWorkbenchModal registration, API wiring, and WCAG 2.2 AA invariants', () => {
  it('is registered in LABS_HUB_CATALOG, CommandPalette, and lazily wired in main.ts', () => {
    const entry = LABS_HUB_CATALOG.find((e) => e.id === 'upstream-rt-workbench');
    assert.ok(entry, 'upstream-rt-workbench entry missing from LABS_HUB_CATALOG');
    assert.equal(entry.actionKey, 'onOpenUpstreamRtWorkbench');
    assert.equal(entry.category, 'galaxy-ism');

    const mainSrc = readUi('main.ts');
    assert.match(mainSrc, /createLazyModal\(\s*'upstreamRtWorkbench'/);
    assert.match(mainSrc, /import\('\.\/components\/UpstreamRtWorkbenchModal'\)/);
    assert.match(mainSrc, /onOpenUpstreamRtWorkbench:\s*\(\)\s*=>\s*openUpstreamRtWorkbench\(\)/);

    const paletteSrc = readUi('components/CommandPalette.ts');
    assert.match(paletteSrc, /onOpenUpstreamRtWorkbench\?:\s*\(\)\s*=>\s*void/);
  });

  it('wires all three Phase B3 upstream RT endpoints and all six engines', () => {
    const src = readUi('components/UpstreamRtWorkbenchModal.ts');
    assert.match(src, /\/api\/upstream-rt\/status/);
    assert.match(src, /\/api\/upstream-rt\/generate-deck/);
    assert.match(src, /\/api\/upstream-rt\/upload-input/);
    assert.match(src, /\/api\/upstream-rt\/run/);

    for (const eng of ['cloudy', 'pyneb', 'radmc3d', 'rascas', 'powderday', 'thor', 'smart']) {
      assert.ok(src.includes(`${eng}:`), `Missing engine '${eng}' in UpstreamRtWorkbenchModal`);
    }
    assert.match(src, /engine_mode/);
    assert.match(src, /builtin_preview/);
    assert.match(src, /input_file_path/);
    assert.match(src, /urt-export-prov/);
  });

  it('satisfies Tactile Elevated UI, WCAG 2.2 AA ARIA, single data-tooltip, and zero forbidden chars', () => {
    const src = readUi('components/UpstreamRtWorkbenchModal.ts');
    assert.equal(src.includes('\u00b7'), false, 'Forbidden middle dot U+00B7 found');
    assert.equal(src.includes('\u2022'), false, 'Forbidden bullet U+2022 found');
    assert.equal(/\btitle=/.test(src), false, 'Raw title= attribute forbidden; use data-tooltip only');
    assert.match(src, /data-tooltip=/);
    assert.match(src, /setAttribute\('role',\s*'dialog'\)/);
    assert.match(src, /setAttribute\('aria-modal',\s*'true'\)/);
    assert.match(src, /role="tablist"/);
    assert.match(src, /role="tab"/);
    assert.match(src, /aria-selected=/);
    assert.match(src, /:focus-visible/);
    assert.match(src, /import \{ safeFixed \} from '\.\.\/utils\/safeFormat'/);

    const fillTextCalls = src.match(/fillText\([^)]*\)/g) ?? [];
    assert.ok(fillTextCalls.length > 0, 'Expected canvas fillText calls');
    for (const call of fillTextCalls) {
      assert.equal(/\$[^$]+\$/.test(call), false, `Raw LaTeX in fillText: ${call}`);
    }
  });

  it('guards in-flight status, deck, and run requests with AbortController and generation counters', () => {
    const src = readUi('components/UpstreamRtWorkbenchModal.ts');
    assert.match(src, /new AbortController\(\)/);
    assert.match(src, /this\.statusRequestGen/);
    assert.match(src, /this\.deckRequestGen/);
    assert.match(src, /this\.runRequestGen/);
    assert.match(src, /this\.statusAbortController\?\.abort\(\)/);
    assert.match(src, /this\.deckAbortController\?\.abort\(\)/);
    assert.match(src, /this\.runAbortController\?\.abort\(\)/);
    assert.match(src, /public close\([\s\S]*?this\.busy = false;/);
    assert.match(src, /err\.name === 'AbortError'[\s\S]*?if \(gen === this\.runRequestGen\) \{\s*this\.busy = false;/);
  });
});
