import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

const readComponent = (name: string): string =>
  readFileSync(resolve(process.cwd(), 'src', 'components', name), 'utf8');


import { mounted, type ModalLike } from '../../test/toolkitModalProUx';
import { BayesianAbsorberModal } from '../BayesianAbsorberModal';
import { DspsToolkitModal } from '../DspsToolkitModal';
import { PowderdayToolkitModal } from '../PowderdayToolkitModal';
import { UniversalImporterModal } from '../UniversalImporterModal';
import { UpstreamDynamicsWorkbenchModal } from '../UpstreamDynamicsWorkbenchModal';
import { VoInteropModal } from '../VoInteropModal';
import { YtWorkbenchModal } from '../YtWorkbenchModal';

const TARGET_MODALS: Record<string, () => ModalLike> = {
  DspsToolkitModal: () => new DspsToolkitModal(),
  PowderdayToolkitModal: () => new PowderdayToolkitModal(),
  BayesianAbsorberModal: () => new BayesianAbsorberModal(),
  UpstreamDynamicsWorkbenchModal: () => new UpstreamDynamicsWorkbenchModal(),
  UniversalImporterModal: () => new UniversalImporterModal(),
  VoInteropModal: () =>
    new VoInteropModal({
      getContext: () => ({ serializeSession: () => ({}), getActiveSpectra: () => [], getCatalogRows: () => [], getShareableUrl: () => 'https://halosight.local/' }),
      onImportSession: () => undefined,
    }),
  YtWorkbenchModal: () => new YtWorkbenchModal(),
};

/** Mount the modal and return every form control the user can reach without an accessible name. */
async function unlabeledControls(name: string, create: () => ModalLike): Promise<string[]> {
  const out: string[] = [];
  await mounted(
    { name, create, runPath: '/api/__a11y__/run', skeletonLabels: [], canvases: 0, tabs: 0, pointerSelectors: [] },
    'pending',
    async (body) => {
      await new Promise((r) => setTimeout(r, 20));
      for (const el of Array.from(body.querySelectorAll<HTMLElement>('input, select, textarea'))) {
        if (el.getAttribute('type') === 'hidden') continue;
        if (el.getAttribute('type') === 'file' && el.hasAttribute('hidden')) continue;
        if (el.getAttribute('aria-label') || el.getAttribute('aria-labelledby') || el.closest('label')) continue;
        const id = el.getAttribute('id');
        if (id && body.querySelector(`label[for="${id}"]`)) continue;
        out.push(el.outerHTML.slice(0, 120));
      }
    },
  );
  return out;
}

/** Ids whose rendered control must be paired with a `label[for]`. */
async function labelledIds(create: () => ModalLike, ids: string[]): Promise<string[]> {
  const missing: string[] = [];
  await mounted(
    { name: 'labels', create, runPath: '/api/__a11y__/run', skeletonLabels: [], canvases: 0, tabs: 0, pointerSelectors: [] },
    'pending',
    async (body) => {
      await new Promise((r) => setTimeout(r, 20));
      for (const id of ids) {
        if (!body.querySelector(`[id="${id}"]`)) missing.push(`no control #${id}`);
        else if (!body.querySelector(`label[for="${id}"]`)) missing.push(`no label for #${id}`);
      }
    },
  );
  return missing;
}

describe('Wave-78B WCAG 1.3.1 / 4.1.2 modal form control accessible names (A54A-05)', () => {
  for (const [name, create] of Object.entries(TARGET_MODALS)) {
    it(`every form control in the opened ${name} has an accessible name`, async () => {
      assert.deepEqual(await unlabeledControls(name, create), []);
    });
  }

  it('associates DspsToolkitModal sliders and selects with <label for="...">', async () => {
    const ids = ['dsps-redshift', 'dsps-lgm-halo', 'dsps-lgm-crit', 'dsps-t-quench', 'dsps-dt-quench', 'dsps-lg-q-drop', 'dsps-lg-z-solar', 'dsps-a-v', 'dsps-dust-law', 'dsps-filter-suite'];
    assert.deepEqual(await labelledIds(TARGET_MODALS.DspsToolkitModal, ids), []);
  });

  it('associates PowderdayToolkitModal selects and sliders with <label for="...">', async () => {
    assert.deepEqual(await labelledIds(TARGET_MODALS.PowderdayToolkitModal, ['pd-preset-select', 'pd-suite-select', 'pd-dust-law-select']), []);
    const src = readComponent('PowderdayToolkitModal.ts');
    // Slider ids are built from a template, so the template itself is the only stable place to check the pairing.
    assert.ok(src.includes('<label for="${inputId}">${label}</label>') && src.includes('<input id="${inputId}" class="pd-range"'));
  });

  it('keeps explicit aria-label attributes on inline controls of the remaining modals', () => {
    // Rendered only after rows or sessions exist, so these stay as source checks.
    const ba = readComponent('BayesianAbsorberModal.ts');
    assert.match(ba, /data-col="ion"\s+aria-label=/);
    assert.match(ba, /data-col="log_n"\s+aria-label=/);
    assert.match(ba, /data-col="sigma"\s+aria-label=/);
    assert.match(ba, /\[data-col="log_n"\]'\)?\??\.setAttribute\(\s*'aria-label',\s*`Log10 column density for \$\{nextIon\} row \$\{idx \+ 1\}`/);
    assert.match(ba, /\[data-col="sigma"\]'\)?\??\.setAttribute\(\s*'aria-label',\s*`Column density uncertainty sigma for \$\{nextIon\} row \$\{idx \+ 1\}`/);
  });
});

describe('Wave-78B MacroRecorderModal failing response selection (A54A-06)', () => {
  it('reads error text and HTTP status from the actual failing response rather than unconditionally pyRes', () => {
    const src = readComponent('MacroRecorderModal.ts');
    assert.match(
      src,
      /const\s+failedRes\s*=\s*\[valRes,\s*pyRes,\s*nbRes\]\.find\(\(r\)\s*=>\s*!r\.ok\)/,
      'Expected MacroRecorderModal to select the first non-OK response from [valRes, pyRes, nbRes]',
    );
    assert.match(src, /await\s+failedRes\.text\(\)/);
    assert.match(src, /HTTP \$\{failedRes\.status\}/);
    assert.doesNotMatch(
      src,
      /if\s*\(!valRes\.ok\s*\|\|\s*!pyRes\.ok\s*\|\|\s*!nbRes\.ok\)\s*\{\s*const\s+errBody\s*=\s*await\s+pyRes\.text\(\)/s,
    );
  });
});
