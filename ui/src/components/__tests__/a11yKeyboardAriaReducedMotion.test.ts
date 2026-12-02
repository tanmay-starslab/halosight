import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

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

  it('Hdf5Modal filesystem list avoids nested interactive controls and marks feedback banners live', () => {
    const src = readComponent('Hdf5Modal.ts');
    assert.match(
      src,
      /data-slot="fs-entries"\s+role="list"/,
      'fs-entries container should use role="list" to host row + sibling action buttons',
    );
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
    assert.match(
      src,
      /data-slot="feedback"\s+role="status"\s+aria-live="polite"/,
      'Hdf5Modal local feedback banner must be aria-live="polite"',
    );
    assert.match(
      src,
      /data-slot="cat-feedback"\s+role="status"\s+aria-live="polite"/,
      'Hdf5Modal catalog feedback banner must be aria-live="polite"',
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

  it('Async status and error banners across RemoteCompute, ProjectBundle, Science & Toolkit modals declare aria-live', () => {
    const checks: Array<[string, RegExp]> = [
      ['RemoteComputeModal.ts', /data-slot="error-banner"\s+role="alert"\s+aria-live="polite"/],
      ['RemoteComputeModal.ts', /class="rcm-probe-status"\s+role="status"\s+aria-live="polite"/],
      ['ProjectBundleModal.ts', /data-slot="status-banner"\s+role="status"\s+aria-live="polite"/],
      ['EazySextractorToolkitModal.ts', /class="ezs-status error"\s+role="alert"\s+aria-live="polite"/],
      ['PpxfToolkitModal.ts', /class="ppxf-error"\s+role="alert"\s+aria-live="polite"/],
      ['BlindFinderModal.ts', /data-slot="status"\s+role="status"\s+aria-live="polite"/],
      ['LensingPhaseSpaceModal.ts', /class="lp-status-banner"\s+role="alert"\s+aria-live="polite"/],
      ['ShocksCavitiesModal.ts', /class="sc-status-banner"\s+role="alert"\s+aria-live="polite"/],
      ['HelpModal.ts', /class="update-status-box"\s+role="status"\s+aria-live="polite"/],
      ['SedFitterModal.ts', /data-el="status"\s+role="status"\s+aria-live="polite"/],
    ];
    for (const [file, pattern] of checks) {
      const src = readComponent(file);
      assert.match(src, pattern, `${file}: expected ${pattern}`);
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
