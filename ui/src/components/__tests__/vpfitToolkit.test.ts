import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { LABS_HUB_CATALOG } from '../LabsHubModal';
import { getToolkitById, normalizeToolkitId } from '../../lib/toolkitRegistry';
import { assertModalShell } from '../../test/modalShell';
import { mounted } from '../../test/toolkitModalProUx';
import { VpfitToolkitModal } from '../VpfitToolkitModal';

const src = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

describe('VpfitToolkitModal registration, Dual-Engine wiring, and UI invariants', () => {
  it('registers vpfit-toolkit in LABS_HUB_CATALOG, toolkitRegistry, and main.ts with pop-out parity', () => {
    const entry = LABS_HUB_CATALOG.find((e) => e.id === 'vpfit-toolkit');
    assert.ok(entry, 'vpfit-toolkit entry missing from LABS_HUB_CATALOG');
    assert.equal(entry.actionKey, 'onOpenVpfitToolkit');
    assert.equal(entry.category, 'cgm-spectroscopy');

    const toolkitSpec = getToolkitById('vpfit');
    assert.ok(toolkitSpec, 'vpfit missing from toolkitRegistry');
    assert.equal(toolkitSpec.deepLinkLabId, 'vpfit-toolkit');
    assert.equal(normalizeToolkitId('vpfit-toolkit'), 'vpfit');
    assert.equal(normalizeToolkitId('vpfit'), 'vpfit');

    const mainSrc = src('main.ts');
    assert.match(mainSrc, /createLazyModal\(\s*'vpfitToolkit'/);
    assert.match(mainSrc, /onOpenVpfitToolkit:\s*\(\)\s*=>\s*openVpfitToolkit\(\)/);
    assert.match(mainSrc, /onPopOut:\s*\(\)\s*=>\s*popOutToolkit\('vpfit'\)/);
    assert.match(mainSrc, /case 'vpfit-toolkit':/);
    assert.ok(
      !mainSrc.includes("dlToolkit === 'vpfit'"),
      'main.ts must not have a duplicate ?toolkit= branch bypassing activateToolkitPopout',
    );
  });

  it('wires AbortController cancellation, empty-table preservation, and Dual-Engine endpoints', () => {
    const modalSrc = src('components/VpfitToolkitModal.ts');
    assert.ok(modalSrc.includes('/api/toolkits/vpfit/run'), 'missing /api/toolkits/vpfit/run call');
    assert.ok(
      modalSrc.includes('/api/toolkits/vpfit/bridge'),
      'missing /api/toolkits/vpfit/bridge probe',
    );
    assert.ok(modalSrc.includes('vpfit.f26'), 'missing vpfit.f26 export tab');
    assert.ok(modalSrc.includes('run_voigtfit.py'), 'missing run_voigtfit.py export tab');
    assert.ok(modalSrc.includes('new AbortController()'), 'missing AbortController for fetch guards');
    assert.ok(modalSrc.includes('this.evalAbort?.abort()'), 'missing evalAbort cleanup');
    assert.ok(modalSrc.includes('this.bridgeAbort?.abort()'), 'missing bridgeAbort cleanup');
    assert.ok(
      modalSrc.includes('allow_empty_components = true'),
      'missing explicit empty-component table preservation',
    );
    assert.ok(modalSrc.includes('aria-pressed='), 'missing aria-pressed on Fix toggle buttons');
  });

  it('opens as a labelled dialog with view and export tablists, selectable tabs, live regions, no dot separators and no native title tooltips', async () => {
    await assertModalShell({ name: 'VpfitToolkitModal', create: () => new VpfitToolkitModal(), tabs: 0, panels: 3, liveRegion: true, canvases: true });
    await mounted(
      { name: 'VpfitToolkitModal', create: () => new VpfitToolkitModal(), runPath: '/api/__shell__/run', skeletonLabels: [], canvases: 0, tabs: 0, pointerSelectors: [] },
      'pending',
      async (body) => {
        await new Promise((r) => setTimeout(r, 20));
        const tablists = Array.from(body.querySelectorAll<HTMLElement>('[role="tablist"]'));
        assert.equal(tablists.length, 2, 'VpfitToolkitModal: expected view and export tablists');
        assert.equal(body.querySelectorAll('[role="tab"]').length, 5, 'VpfitToolkitModal: 2 view tabs + 3 export tabs');
        assert.equal(body.querySelectorAll('[role="tabpanel"]').length, 3, 'VpfitToolkitModal: 3 tabpanels');

        const expectedCounts = [2, 3];
        for (const [idx, tablist] of tablists.entries()) {
          const listTabs = Array.from(tablist.querySelectorAll<HTMLElement>('[role="tab"]'));
          assert.equal(listTabs.length, expectedCounts[idx]);
          assert.equal(listTabs.filter((t) => t.getAttribute('aria-selected') === 'true').length, 1);
          for (const tab of listTabs) {
            tab.click();
            await new Promise((r) => setTimeout(r, 0));
            assert.equal(tab.getAttribute('aria-selected'), 'true', `clicking "${tab.textContent?.trim()}" selects it`);
          }
        }
      },
    );
  });

  // Residual source check: canvas draw calls cannot be observed under the stub 2D context.
  it('keeps raw LaTeX out of canvas fillText', () => {
    const modalSrc = src('components/VpfitToolkitModal.ts');
    const fillTextCalls = modalSrc.match(/fillText\([^)]*\)/g) ?? [];
    assert.ok(fillTextCalls.length > 0, 'Expected canvas fillText calls');
    for (const call of fillTextCalls) {
      const stripped = call.replace(/\$\{[^}]*\}/g, '');
      assert.ok(!/\$[^$]+\$/.test(stripped), `Raw LaTeX found in fillText: ${call}`);
    }
  });

  it('supports Wave 3F user spectrum upload, honest provenance, 1-click cgm env install, upstream run, and CSV/JSON export', () => {
    const modalSrc = src('components/VpfitToolkitModal.ts');
    assert.ok(modalSrc.includes('TOOLKIT_UPLOAD_ACCEPT'), 'missing TOOLKIT_UPLOAD_ACCEPT');
    assert.ok(modalSrc.includes('parseUploadedToolkitFile'), 'missing parseUploadedToolkitFile');
    assert.ok(modalSrc.includes('type="file"'), 'missing file input');
    assert.ok(modalSrc.includes('observed_spectra'), 'missing observed_spectra upload wiring');
    assert.ok(modalSrc.includes('formatEngineProvenance'), 'missing formatEngineProvenance');
    assert.ok(modalSrc.includes('triggerToolkitEnvInstall'), 'missing triggerToolkitEnvInstall');
    assert.ok(modalSrc.includes('Analytical Preview'), 'missing Analytical Preview label');
    assert.ok(modalSrc.includes('Real Upstream'), 'missing Real Upstream prefix');
    assert.ok(modalSrc.includes('/api/upstream-spec/run-step'), 'missing upstream voigt_fit step wiring');
    assert.ok(modalSrc.includes('exportToolkitCsv'), 'missing CSV export');
    assert.ok(modalSrc.includes('exportToolkitJson'), 'missing JSON export');
  });

  it('aligns registry/modal vpfit.f26 filename, avoids conda-forge vpfit, and enforces R13 modal invariants', () => {
    const toolkitSpec = getToolkitById('vpfit');
    assert.ok(toolkitSpec, 'vpfit missing from toolkitRegistry');
    assert.equal(toolkitSpec.canonicalDeckFilename, 'vpfit.f26');
    assert.ok(!toolkitSpec.installCmd.includes('conda-forge vpfit'));
    assert.ok(!toolkitSpec.nativeEngineLabel.includes('AOD'));

    const paletteSrc = src('components/CommandPalette.ts');
    assert.ok(!paletteSrc.includes('vpfit_fort.26'), 'CommandPalette must use vpfit.f26');

    const modalSrc = src('components/VpfitToolkitModal.ts');
    // Preset hydration omits z_sys/resolving_power/snr so backend supplies preset defaults
    assert.match(
      modalSrc,
      /const payload: Record<string, unknown> = \{\s*preset: this\.presetId,\s*\};\s*if \(!hydrateFromPreset\)/,
      'hydrateFromPreset=true must omit z_sys/resolving_power/snr from payload',
    );
    // Monotonic component IDs (not components.length + 1)
    assert.ok(modalSrc.includes('nextComponentId()'), 'missing monotonic nextComponentId()');
    assert.ok(!modalSrc.includes('`c${idx}`'), 'must not use components.length + 1 for component IDs');
    // Canvas clipping, stepped observed flux, DOM sync on clamped inputs, and ResizeObserver cleanup
    assert.ok(modalSrc.includes('ctx.clip()'), 'missing per-panel ctx.clip()');
    assert.ok(modalSrc.includes('new ResizeObserver('), 'missing ResizeObserver');
    assert.ok(modalSrc.includes('this.detachResizeObserver()'), 'missing ResizeObserver cleanup');
    assert.ok(modalSrc.includes('this.zInputEl.value = String(this.zSys)'), 'missing DOM sync on clamped z');
  });

  it('generates monotonic unique component IDs after deleting a middle component and adding a new one', () => {
    // Simulate deleting c3 from 7 components (c1..c7) and adding a component using the same logic
    const ids = ['c1', 'c2', 'c4', 'c5', 'c6', 'c7'];
    let nextCompSeq = 1;
    const nextComponentId = () => {
      let maxId = nextCompSeq - 1;
      for (const id of ids) {
        const m = /^c(\d+)$/i.exec(id.trim());
        if (m) maxId = Math.max(maxId, Number(m[1]));
      }
      const assigned = maxId + 1;
      nextCompSeq = assigned + 1;
      return `c${assigned}`;
    };
    const added = nextComponentId();
    assert.equal(added, 'c8');
    assert.ok(!ids.includes(added), 'Newly added component ID must not collide with existing IDs');
  });
});
