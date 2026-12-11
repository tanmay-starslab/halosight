// Source-level on purpose: the remaining checks are the clickable-row keyboard markup of eleven science modals, which render only from full /run result payloads, and a repo-wide reduced-motion lint over component sources; no covering test (e2e_a11y_smoke.py does not open these modals or evaluate reduced motion). Upload modal, Hdf5 rows, notebook drawer focus return and the RemoteCompute and Help live regions are mounted in a11yKeyboardMounted.test.ts.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { withDom } from '../../test/domHarness';
import { BlindFinderModal } from '../BlindFinderModal';
import { EazySextractorToolkitModal } from '../EazySextractorToolkitModal';
import { Hdf5Modal } from '../Hdf5Modal';
import { LensingPhaseSpaceModal } from '../LensingPhaseSpaceModal';
import { PpxfToolkitModal } from '../PpxfToolkitModal';
import { ProjectBundleModal } from '../ProjectBundleModal';
import { RemoteComputeModal } from '../RemoteComputeModal';
import { SedFitterModal } from '../SedFitterModal';
import { ShocksCavitiesModal } from '../ShocksCavitiesModal';
import { sanitizeProjectBundle } from '../../lib/projectBundle';

const COMPONENTS_DIR = resolve(process.cwd(), 'src', 'components');

function readComponent(fileName: string): string {
  return readFileSync(resolve(COMPONENTS_DIR, fileName), 'utf8');
}

describe('Accessibility: keyboard operability, Escape/focus traps, aria-live & prefers-reduced-motion', () => {
  it('Hdf5Modal mounts a role=list entries container and live feedback banners', async () => {
    await withDom(async ({ document }) => {
      globalThis.fetch = (async () => new Response('{}', { status: 404 })) as typeof fetch;
      const m = new Hdf5Modal();
      document.body.appendChild(m.el);
      m.open();
      await new Promise((r) => setTimeout(r, 30));
      assert.ok(m.el.querySelector('[data-slot="fs-entries"][role="list"]'), 'fs-entries hosts row + sibling action buttons as a list');
      for (const slot of ['feedback', 'cat-feedback']) {
        assert.ok(m.el.querySelector(`[data-slot="${slot}"][role="status"][aria-live="polite"]`), `${slot} banner must be aria-live polite`);
      }
    });
  });

  it('Clickable <tr> rows across Science Modals are keyboard-operable without nested button roles', () => {
    const blindFinderSrc = readComponent('BlindFinderModal.ts');
    assert.doesNotMatch(
      blindFinderSrc,
      /<tr[^>]*data-select-sys[^>]*role="button"/,
      'BlindFinderModal.ts: row containing Deblend button must not use role="button" on <tr>',
    );
    assert.match(
      blindFinderSrc,
      /<button type="button" class="bf-row-select-btn" data-select-sys-btn="\$\{idx\}" aria-pressed=/,
      'BlindFinderModal.ts: system rows must expose a native keyboard-reachable selection button',
    );

    const modals = [
      'BlazarNeutrinoModal.ts',
      'CmbSpectraModal.ts',
      'CosmoEvolutionModal.ts',
      'ExoplanetSpecModal.ts',
      'GrbAfterglowModal.ts',
      'HabitabilityEbmModal.ts',
      'PdrAstrochemModal.ts',
      'ProtoDiskModal.ts',
      'ReionizationModal.ts',
      'StellarEvoModal.ts',
      'XrayBinaryModal.ts',
    ];
    for (const file of modals) {
      const src = readComponent(file);
      assert.match(
        src,
        /<tr[^>]*tabindex="0"\s+role="button"/,
        `${file}: clickable <tr> must include tabindex="0" role="button"`,
      );
      assert.match(
        src,
        /addEventListener\('keydown'[\s\S]{0,240}e\.key === 'Enter' \|\| e\.key === ' '/,
        `${file}: clickable <tr> must handle Enter and Space keys`,
      );
    }
  });

  it('Async status and error banners across RemoteCompute, ProjectBundle, Science & Toolkit modals declare aria-live', async () => {
    const live = (extra: string) => `${extra}[aria-live="polite"]`;
    const cases: Array<[string, () => { el: HTMLElement; open?: () => void }, string]> = [
      ['RemoteComputeModal', () => new RemoteComputeModal() as never, live('[data-slot="error-banner"][role="alert"]')],
      ['ProjectBundleModal', () => new ProjectBundleModal({ captureCurrentBundle: () => sanitizeProjectBundle({}).bundle, applyProjectBundle: () => {}, onCopyText: async () => true }) as never, live('[data-slot="status-banner"][role="status"]')],
      ['EazySextractorToolkitModal', () => new EazySextractorToolkitModal() as never, live('.ezs-status.error[role="alert"]')],
      ['PpxfToolkitModal', () => new PpxfToolkitModal() as never, live('.ppxf-error[role="alert"]')],
      ['BlindFinderModal', () => new BlindFinderModal() as never, live('[data-slot="status"][role="status"]')],
      ['LensingPhaseSpaceModal', () => new LensingPhaseSpaceModal() as never, live('.lp-status-banner[role="alert"]')],
      ['ShocksCavitiesModal', () => new ShocksCavitiesModal() as never, live('.sc-status-banner[role="alert"]')],
      ['SedFitterModal', () => new SedFitterModal() as never, live('[data-el="status"][role="status"]')],
    ];
    for (const [name, create, selector] of cases) {
      await withDom(async ({ document }) => {
        const realFetch = globalThis.fetch;
        globalThis.fetch = (async () => new Response('{}', { status: 404 })) as typeof fetch;
        try {
          const m = create();
          document.body.appendChild(m.el);
          m.open?.();
          await new Promise((r) => setTimeout(r, 30));
          assert.ok(m.el.querySelector(selector), `${name}: expected ${selector}`);
        } finally {
          globalThis.fetch = realFetch;
        }
      });
    }
  });

  it('Every component injecting a <style> tag with animations or transitions includes prefers-reduced-motion', () => {
    const files = readdirSync(COMPONENTS_DIR)
      .filter((f) => f.endsWith('.ts'))
      .sort();
    const offenders: string[] = [];
    for (const file of files) {
      const src = readComponent(file);
      if (
        (src.includes("createElement('style')") || src.includes('createElement("style")')) &&
        /\b(?:animation|transition)\s*:/.test(src) &&
        !src.includes('prefers-reduced-motion')
      ) {
        offenders.push(file);
      }
    }
    assert.deepEqual(
      offenders,
      [],
      `Component <style> blocks with animation/transition missing prefers-reduced-motion: ${offenders.join(', ')}`,
    );
  });
});
