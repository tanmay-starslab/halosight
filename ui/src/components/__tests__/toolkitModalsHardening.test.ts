import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

const componentsDir = resolve(process.cwd(), 'src', 'components');
const readComponent = (name: string): string => readFileSync(resolve(componentsDir, name), 'utf8');

const ALL_TOOLKIT_AND_STUDIO_MODALS = [
  ...readdirSync(componentsDir)
    .filter((f) => f.endsWith('ToolkitModal.ts'))
    .sort(),
  'TimeSeriesStudioModal.ts',
];

describe('Wave 48E Toolkit Modals — Race Guards, Leak Cleanup, and WCAG 2.2 A11y', () => {
  it('Finding #1: TimeSeriesStudioModal guards openSequence, fetchFrame, and export fetches with AbortControllers and cleans up store subscription', () => {
    const src = readComponent('TimeSeriesStudioModal.ts');

    // Dedicated AbortControllers and generation counters
    assert.match(src, /private openRequestSeq\s*=\s*0/);
    assert.match(src, /private frameRequestSeq\s*=\s*0/);
    assert.match(src, /private openAbort:\s*AbortController\s*\|\s*null\s*=\s*null/);
    assert.match(src, /private frameAbort:\s*AbortController\s*\|\s*null\s*=\s*null/);
    assert.match(src, /private exportAbort:\s*AbortController\s*\|\s*null\s*=\s*null/);

    // All three fetch() calls pass signal: controller.signal
    const fetchMatches = src.match(/await fetch\(/g) ?? [];
    assert.equal(fetchMatches.length, 3, 'Expected 3 fetch() call sites in TimeSeriesStudioModal');
    const signalMatches = src.match(/signal:\s*controller\.signal/g) ?? [];
    assert.equal(signalMatches.length, 3, 'All 3 fetch() calls must pass AbortController signal');

    // AbortError ignored and abortPendingRequests called in close() and destroy()
    assert.match(src, /isAbortError/);
    assert.match(src, /close\([^)]*\):[\s\S]*?this\.abortPendingRequests\(\)/);
    assert.match(src, /destroy\(\):[\s\S]*?this\.abortPendingRequests\(\)/);

    // store.subscribe() unsubscribe callback retained and called in destroy()
    assert.match(src, /this\.unsubStore\s*=\s*store\.subscribe\(/);
    assert.match(src, /destroy\(\):[\s\S]*?this\.unsubStore\?\.\(\)/);
  });

  it('Finding #2: GalfitToolkitModal uses API_BASE for all endpoints and aborts bridge status probes in Galfit, Colossus, Ppxf, and Prospector', () => {
    const galfit = readComponent('GalfitToolkitModal.ts');
    assert.match(galfit, /import\s*\{\s*API_BASE\s*\}\s*from\s*'\.\.\/api\/client'/);
    assert.ok(
      !galfit.includes("fetch('/api/toolkits/galfit/"),
      'GalfitToolkitModal must not hardcode relative /api/toolkits/galfit/ fetch URLs',
    );
    assert.match(galfit, /fetch\(`\$\{API_BASE\}\/api\/toolkits\/galfit\/status`/);
    assert.match(galfit, /fetch\(`\$\{API_BASE\}\/api\/toolkits\/galfit\/run`/);
    assert.match(galfit, /statusAbortController\?\.abort\(\)/);
    assert.ok(
      !/if\s*\(!this\.bridgeChecked\)\s*\{\s*this\.bridgeChecked\s*=\s*true;/.test(galfit),
      'GalfitToolkitModal must not mark bridgeChecked before probeExternalBridge completes',
    );
    assert.match(galfit, /probeExternalBridge\([\s\S]*?this\.bridgeChecked\s*=\s*true/);

    const colossus = readComponent('ColossusToolkitModal.ts');
    assert.match(
      colossus,
      /fetch\(`\$\{API_BASE\}\/api\/toolkits\/colossus\/status`,\s*\{\s*signal:\s*ctrl\.signal/,
    );
    assert.match(colossus, /statusAbortCtrl\?\.abort\(\)/);

    const ppxf = readComponent('PpxfToolkitModal.ts');
    assert.match(
      ppxf,
      /fetch\(`\$\{API_BASE\}\/api\/toolkits\/ppxf\/status`,\s*\{\s*signal:\s*controller\.signal/,
    );
    assert.match(ppxf, /bridgeAbortController\.abort\(\)/);

    const prospector = readComponent('ProspectorToolkitModal.ts');
    assert.match(
      prospector,
      /fetch\(`\$\{API_BASE\}\/api\/toolkits\/prospector\/bridge`,\s*\{\s*signal:\s*controller\.signal/,
    );
    assert.match(prospector, /bridgeAbortController\?\.abort\(\)/);
    assert.ok(
      !/if\s*\(!this\.bridgeProbed\)\s*\{\s*this\.bridgeProbed\s*=\s*true;/.test(prospector),
      'ProspectorToolkitModal must not mark bridgeProbed before probeBridgeStatus completes',
    );
    assert.match(prospector, /probeBridgeStatus\([\s\S]*?this\.bridgeProbed\s*=\s*true/);
  });

  it('Finding #3: BagpipesToolkitModal cleans up ResizeObserver, store subscription, and provides destroy()', () => {
    const src = readComponent('BagpipesToolkitModal.ts');
    assert.match(src, /this\.unsubStore\s*=\s*store\.subscribe\(/);
    assert.match(src, /open\([^)]*\):[\s\S]*?this\.resizeObserver\?\.observe\(this\.el\)/);
    assert.match(src, /close\([^)]*\):[\s\S]*?this\.resizeObserver\?\.disconnect\(\)/);
    assert.match(src, /destroy\(\):\s*void/);
    assert.match(src, /destroy\(\):[\s\S]*?this\.resizeObserver\?\.disconnect\(\)/);
    assert.match(src, /destroy\(\):[\s\S]*?this\.unsubStore\?\.\(\)/);
    assert.match(src, /destroy\(\):[\s\S]*?this\.el\.remove\(\)/);
  });

  it('Finding #4: CigaleToolkitModal cleans up ResizeObserver, store subscription, and provides destroy()', () => {
    const src = readComponent('CigaleToolkitModal.ts');
    assert.match(src, /this\.unsubStore\s*=\s*store\.subscribe\(/);
    assert.match(src, /open\(\):[\s\S]*?this\.resizeObserver\?\.observe\(this\.canvas\)/);
    assert.match(src, /close\([^)]*\):[\s\S]*?this\.resizeObserver\?\.disconnect\(\)/);
    assert.match(src, /destroy\(\):\s*void/);
    assert.match(src, /destroy\(\):[\s\S]*?this\.resizeObserver\?\.disconnect\(\)/);
    assert.match(src, /destroy\(\):[\s\S]*?this\.unsubStore\?\.\(\)/);
    assert.match(src, /destroy\(\):[\s\S]*?this\.el\.remove\(\)/);
  });

  it('Finding #5: PynbodyToolkitModal uses a removable keydown handler and provides destroy()', () => {
    const src = readComponent('PynbodyToolkitModal.ts');
    assert.ok(
      !/document\.addEventListener\(\s*'keydown'\s*,\s*\(/.test(src),
      'PynbodyToolkitModal must not attach an anonymous document keydown listener',
    );
    assert.match(src, /document\.addEventListener\('keydown',\s*this\.keydownHandler\)/);
    assert.match(src, /document\.removeEventListener\('keydown',\s*this\.keydownHandler\)/);
    assert.match(src, /public destroy\(\):\s*void/);
  });

  it('Finding #6: RockstarToolkitModal removes its document keydown listener on close/destroy and provides destroy()', () => {
    const src = readComponent('RockstarToolkitModal.ts');
    assert.match(src, /document\.addEventListener\('keydown',\s*this\.keydownHandler\)/);
    assert.match(src, /document\.removeEventListener\('keydown',\s*this\.keydownHandler\)/);
    assert.match(src, /public destroy\(\):\s*void/);
    assert.match(src, /destroy\(\):[\s\S]*?this\.backdrop\?\.remove\(\)/);
  });

  it('Finding #7: TimeSeriesStudioModal and all toolkit modals support Escape key dismissal with cleanup', () => {
    assert.ok(ALL_TOOLKIT_AND_STUDIO_MODALS.length >= 27);

    // TimeSeriesStudioModal handles Escape before editable-target early return
    const tsSrc = readComponent('TimeSeriesStudioModal.ts');
    const escIdx = tsSrc.indexOf("e.key === 'Escape'");
    const tagIdx = tsSrc.indexOf("tag === 'input'");
    assert.ok(escIdx > 0 && tagIdx > 0 && escIdx < tagIdx, 'TimeSeriesStudioModal Escape must run before input/select guard');

    for (const file of ALL_TOOLKIT_AND_STUDIO_MODALS) {
      const src = readComponent(file);
      assert.ok(src.includes('Escape'), `${file} is missing Escape key dismissal (WCAG 2.1.1)`);
    }

    // All newly-wired Escape modals detach their keydown listener cleanly (or delegate to ModalFocusTrap onEscape)
    const newlyWiredEscapeModals = [
      'BagpipesToolkitModal.ts',
      'CigaleToolkitModal.ts',
      'MesaToolkitModal.ts',
      'PpxfToolkitModal.ts',
      'ProspectorToolkitModal.ts',
      'PynebToolkitModal.ts',
      'VpfitToolkitModal.ts',
    ];
    for (const file of newlyWiredEscapeModals) {
      const src = readComponent(file);
      assert.match(
        src,
        /document\.addEventListener\('keydown',\s*this\.handleKeyDown\)/,
        `${file} must attach handleKeyDown on open`,
      );
      assert.match(
        src,
        /document\.removeEventListener\('keydown',\s*this\.handleKeyDown\)/,
        `${file} must detach handleKeyDown on close/destroy`,
      );
    }
    const htSrc = readComponent('HalotoolsToolkitModal.ts');
    assert.match(htSrc, /new ModalFocusTrap\(this\.el,\s*\{[\s\S]*?onEscape:/);
  });

  it('Finding #8: TimeSeriesStudioModal and all 26 toolkit modals synchronize aria-hidden and save/restore focus (WCAG 2.4.3 / 4.1.2)', () => {
    for (const file of ALL_TOOLKIT_AND_STUDIO_MODALS) {
      const src = readComponent(file);
      assert.match(
        src,
        /setAttribute\('aria-hidden',\s*'true'\)/,
        `${file} must set aria-hidden="true" when closed`,
      );
      assert.match(
        src,
        /setAttribute\('aria-hidden',\s*'false'\)/,
        `${file} must set aria-hidden="false" when open`,
      );
      const usesFocusTrap = /new ModalFocusTrap/.test(src) && /focusTrap\?\.deactivate/.test(src);
      assert.ok(
        usesFocusTrap || /document\.activeElement/.test(src),
        `${file} must capture document.activeElement before opening (directly or via ModalFocusTrap)`,
      );
      assert.ok(
        usesFocusTrap || /\.focus\(\)/.test(src),
        `${file} must move focus into the dialog and restore focus on close (directly or via ModalFocusTrap)`,
      );
    }
  });
});
