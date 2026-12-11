// Source-level on purpose: the remaining parts are a repo-wide reduced-motion lint and row or drawer code that needs result data or app wiring to render (the aria-live banners and Hdf5 list are mounted); real behaviour covered by e2e_a11y_smoke.py.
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
  it('ObsOverlayPicker upload modal supports Escape dismissal, focus restoration, keyboard file button, and live error banner', () => {
    const src = readComponent('ObsOverlayPicker.ts');
    assert.match(src, /role="alert"\s+aria-live="polite"/, 'obs-upload-err must be a live alert region');
    assert.match(
      src,
      /<button type="button" class="obs-btn-sec" data-obs-up-file-btn>Load File\.\.\.<\/button>/,
      'Load File must be a native keyboard-reachable button',
    );
    assert.doesNotMatch(
      src,
      /<label[^>]*>[\s\S]*?data-obs-up-file[\s\S]*?display:\s*none/,
      'File input must not be hidden inside a non-focusable label wrapper',
    );
    assert.match(src, /e\.key === 'Escape'/, 'openUploadModal must handle Escape dismissal');
    assert.match(src, /window\.addEventListener\('keydown',\s*onKeyDown,\s*true\)/);
    assert.match(src, /window\.removeEventListener\('keydown',\s*onKeyDown,\s*true\)/);
    assert.match(src, /previousFocus/, 'openUploadModal must restore focus on close');
    assert.match(
      src,
      /!this\.popoverEl\.contains\(el\)/,
      'openUploadModal must fall back to visible picker trigger when previousFocus is inside hidden popover',
    );
    assert.match(
      src,
      /!el\.closest\('\[hidden\], \[inert\]'\)/,
      'openUploadModal must not attempt to focus an element inside a hidden or inert ancestor',
    );
  });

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

  it('Hdf5Modal row actions are native buttons', () => {
    // Source-level on purpose: the rows only exist after a filesystem listing from a backend; real behaviour covered by the e2e_a11y_smoke.py Playwright job.
    const src = readComponent('Hdf5Modal.ts');
    assert.match(
      src,
      /const rowMain = document\.createElement\('button'\)/,
      'Primary row trigger must be a dedicated sibling button',
    );
    assert.match(
      src,
      /const browseBtn = document\.createElement\('button'\)/,
      'Shards inline action must be a native button',
    );
    assert.match(
      src,
      /const openTag = document\.createElement\('button'\)/,
      'Open inline action must be a native button',
    );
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

  it('NotebookConsoleDrawer restores focus on close and marks execution status live', () => {
    const src = readComponent('NotebookConsoleDrawer.ts');
    assert.match(src, /private returnFocusEl:\s*HTMLElement \| null = null/);
    assert.match(src, /this\.returnFocusEl\s*=/, 'open() must capture activeElement before moving focus');
    assert.match(src, /target\.focus\(\{\s*preventScroll:\s*true\s*\}\)/, 'close() must restore focus');
    assert.match(
      src,
      /data-slot="output-status"\s+role="status"\s+aria-live="polite"/,
      'Execution status must be an aria-live="polite" status region',
    );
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

  it('RemoteCompute probe status and Help update status declare aria-live', () => {
    // Source-level on purpose: both banners are created only after a live probe or on a lazily built Help tab; real behaviour covered by the e2e_a11y_smoke.py Playwright job.
    for (const [file, pattern] of [
      ['RemoteComputeModal.ts', /class="rcm-probe-status"\s+role="status"\s+aria-live="polite"/],
      ['HelpModal.ts', /class="update-status-box"\s+role="status"\s+aria-live="polite"/],
    ] as Array<[string, RegExp]>) {
      assert.match(readComponent(file), pattern, `${file}: expected ${pattern}`);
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
