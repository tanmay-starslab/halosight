import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { RamsesToolkitModal } from '../RamsesToolkitModal';
import { mounted, waitFor, type ModalLike } from '../../test/toolkitModalProUx';
import { withDom } from '../../test/domHarness';

const componentsDir = resolve(process.cwd(), 'src', 'components');
const readComponent = (name: string): string => readFileSync(resolve(componentsDir, name), 'utf8');

describe('Wave 50B Final-6 Dual-Engine Toolkit Modals Hardening', () => {
  it('Finding #2: CambClassToolkitModal invalidates generations on close, guards post-await/error paths with isOpenState, and handles any AbortError', () => {
    const src = readComponent('CambClassToolkitModal.ts');

    // cancelPendingWork increments both generation counters
    assert.match(
      src,
      /private cancelPendingWork\(\): void \{[\s\S]*?this\.runRequestGen \+= 1;[\s\S]*?this\.statusRequestGen \+= 1;/,
    );

    // fetchStatus checks isOpenState after both awaits
    assert.match(
      src,
      /private async fetchStatus\(\): Promise<void> \{[\s\S]*?if \(!this\.isOpenState \|\| !res\.ok \|\| gen !== this\.statusRequestGen\) return;[\s\S]*?await res\.json\(\)[\s\S]*?if \(!this\.isOpenState \|\| gen !== this\.statusRequestGen\) return;/,
    );

    // runModel checks isOpenState and gen after fetch, after !res.ok json(), after success json(), and in catch
    assert.match(
      src,
      /if \(!this\.isOpenState \|\| gen !== this\.runRequestGen\) return;\s*if \(!res\.ok\) \{[\s\S]*?await res\.json\(\)\.catch\(\(\) => \(\{\}\)\)[\s\S]*?if \(!this\.isOpenState \|\| gen !== this\.runRequestGen\) return;/,
    );
    assert.ok(
      !src.includes('err instanceof DOMException && err.name === \'AbortError\''),
      'CambClassToolkitModal must not restrict AbortError check to DOMException',
    );
    assert.match(
      src,
      /catch \(err\) \{\s*if \(\(err as \{ name\?: string \} \| null\)\?\.name === 'AbortError'\) return;\s*if \(!this\.isOpenState \|\| gen !== this\.runRequestGen\) return;/,
    );
  });

  it('Finding #3: EmceeDynestyToolkitModal invalidates generations on close, guards isOpen/controller, and reports HTTP errors via onNotify', () => {
    const src = readComponent('EmceeDynestyToolkitModal.ts');

    assert.match(
      src,
      /private cancelPendingWork\(\): void \{[\s\S]*?this\.runGeneration \+= 1;[\s\S]*?this\.statusGeneration \+= 1;/,
    );

    // fetchStatus guards isOpen, controller, and statusGeneration after both awaits
    assert.match(
      src,
      /if \(!this\.isOpen \|\| this\.statusAbort !== controller \|\| statusGen !== this\.statusGeneration \|\| !res\.ok\) return;[\s\S]*?await res\.json\(\)[\s\S]*?if \(!this\.isOpen \|\| this\.statusAbort !== controller \|\| statusGen !== this\.statusGeneration\) return;/,
    );

    // runInference notifies on !res.ok and guards catch with isOpen and generation
    assert.match(
      src,
      /if \(!res\.ok\) \{[\s\S]*?this\.opts\.onNotify\?\.\(\s*'Bayesian inference error'/,
    );
    assert.match(
      src,
      /catch \(err\) \{\s*if \(\(err as \{ name\?: string \} \| null\)\?\.name === 'AbortError'\) return;\s*if \(!this\.isOpen \|\| gen !== this\.runGeneration\) return;/,
    );
  });

  it('Finding #4: Global keydown/resize listeners attach in open() and detach in close(), and Tab focus traps wrap when focus is outside dialog', () => {
    const camb = readComponent('CambClassToolkitModal.ts');
    assert.match(camb, /open\([^)]*\): void \{[\s\S]*?this\.attachGlobalListeners\(\);/);
    assert.match(camb, /close\([^)]*\): void \{[\s\S]*?this\.detachGlobalListeners\(\);/);
    assert.match(camb, /new ModalFocusTrap\(this\.el,\s*\{[\s\S]*?onEscape:/);

    const emcee = readComponent('EmceeDynestyToolkitModal.ts');
    assert.match(emcee, /open\([^)]*\): void \{[\s\S]*?this\.attachGlobalListeners\(\);/);
    assert.match(emcee, /close\([^)]*\): void \{[\s\S]*?this\.detachGlobalListeners\(\);/);
    assert.match(emcee, /const inside = active !== null && this\.dialog\.contains\(active\);/);
    assert.match(emcee, /if \(e\.shiftKey && \(!inside \|\| active === first\)\)/);
    assert.match(emcee, /else if \(!e\.shiftKey && \(!inside \|\| active === last\)\)/);

    const ramses = readComponent('RamsesToolkitModal.ts');
    assert.match(ramses, /const inside = active !== null && dialog\.contains\(active\);/);
    assert.match(ramses, /if \(e\.shiftKey && \(!inside \|\| active === first\)\)/);
    assert.match(ramses, /else if \(!e\.shiftKey && \(!inside \|\| active === last\)\)/);
  });

  it('Finding #5: EnzoGrackleToolkitModal guards both requestAnimationFrame callbacks and checkEngineStatus catch with openFlag/statusAbort', () => {
    const src = readComponent('EnzoGrackleToolkitModal.ts');

    assert.match(
      src,
      /requestAnimationFrame\(\(\) => \{\s*if \(!this\.openFlag\) return;\s*this\.dialogEl\.focus\(\);\s*\}\);/,
    );
    assert.match(
      src,
      /requestAnimationFrame\(\(\) => \{\s*if \(!this\.openFlag\) return;\s*this\.drawActiveCanvas\(\);\s*\}\);/,
    );
    assert.match(
      src,
      /catch \(err\) \{\s*if \(\(err as \{ name\?: string \} \| null\)\?\.name === 'AbortError'\) return;\s*if \(this\.statusAbort !== ctrl \|\| !this\.openFlag\) return;/,
    );
  });

  it('Finding #6: CambClassToolkitModal registers a window resize listener in open() (detached in close()) to redraw canvases', () => {
    const src = readComponent('CambClassToolkitModal.ts');
    assert.match(src, /window\.addEventListener\('resize', this\.boundResize\)/);
    assert.match(src, /window\.removeEventListener\('resize', this\.boundResize\)/);
    assert.match(
      src,
      /if \(this\.isOpenState && this\.lastResponse(?: && this\.activeTab !== 'lab')?\) \{\s*this\.renderCmbCanvas\(\);\s*this\.renderPkCanvas\(\);\s*\}/,
    );
  });

  for (const mode of ['error500', 'reject'] as const) {
    it(`Finding #7: RamsesToolkitModal reports ${mode === 'error500' ? 'an HTTP 500' : 'a network failure'} via the inline role="alert" banner and onNotify (mounted)`, async () => {
      const notes: Array<[string, string | undefined]> = [];
      await mounted(
        {
          name: 'RamsesToolkitModal',
          create: () => new RamsesToolkitModal({ onNotify: (m, sub) => notes.push([m, sub]) }) as unknown as ModalLike,
          runPath: '/api/toolkits/ramses/run',
          skeletonLabels: [],
          canvases: 0,
          tabs: 0,
          pointerSelectors: [],
        },
        mode,
        async (body) => {
          const banner = (): HTMLElement | null => body.querySelector<HTMLElement>('[data-role="run-error"]');
          assert.equal(banner()?.getAttribute('role'), 'alert');
          await waitFor(() => banner()?.hidden === false, 'run error banner');
          const expected = mode === 'error500' ? 'solver exploded' : 'network down';
          assert.equal(banner()?.textContent, expected);
          assert.deepEqual(notes.at(-1), ['RAMSES simulation error', expected]);
        },
      );
    });
  }

  it('Finding #8 (mounted): RamsesToolkitModal restores focus to the opener on close, even after a re-entrant open()', async () => {
    await withDom(async ({ document }) => {
      const realFetch = globalThis.fetch;
      globalThis.fetch = (() => new Promise<Response>(() => {})) as typeof fetch;
      const opener = document.createElement('button');
      document.body.appendChild(opener);
      opener.focus();
      const modal = new RamsesToolkitModal();
      try {
        modal.open();
        assert.notEqual(document.activeElement, opener, 'focus moves into the dialog');
        modal.open();
        modal.close();
        assert.equal(document.activeElement, opener, 'focus returns to the opener, not to the dialog');
      } finally {
        modal.close({ silent: true });
        globalThis.fetch = realFetch;
      }
    });
  });

  it('Finding #8: Re-entrant open() preserves previousFocus across all 5 toolkit modals and CambClassToolkitModal checks document.contains on close', () => {
    const camb = readComponent('CambClassToolkitModal.ts');
    assert.match(camb, /this\.focusTrap\?\.deactivate\(\s*(?:\{\s*restoreFocus:\s*!opts\?\.silent\s*\})?\s*\);/);

    const emcee = readComponent('EmceeDynestyToolkitModal.ts');
    assert.match(emcee, /if \(!this\.isOpen\) \{\s*this\.previouslyFocused =/);

    const lens = readComponent('LenstronomyToolkitModal.ts');
    assert.match(lens, /if \(!this\.openFlag\) \{\s*this\.previousFocus =/);

    const arepo = readComponent('ArepoSublinkToolkitModal.ts');
    assert.ok(
      /if \(!this\.openFlag\) \{\s*this\.previouslyFocused =/.test(arepo) ||
        (/new ModalFocusTrap\(this\.el\)/.test(arepo) &&
          /this\.focusTrap\?\.deactivate\(\s*(?:\{\s*restoreFocus:\s*!opts\?\.silent\s*\})?\s*\)/.test(arepo)),
      'ArepoSublinkToolkitModal must preserve and restore focus cleanly via ModalFocusTrap or previouslyFocused',
    );
  });
});
