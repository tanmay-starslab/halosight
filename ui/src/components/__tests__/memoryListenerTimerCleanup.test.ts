import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

const componentsDir = resolve(process.cwd(), 'src', 'components');
const readComponent = (name: string): string => readFileSync(resolve(componentsDir, name), 'utf8');

describe('Wave 66D — Frontend Memory, Listener, Timer & Subscription Cleanup', () => {
  it('Finding #1: RemoteComputeModal cancels connect polling interval, connect fetch, and preview debounce timer on close() and destroy()', () => {
    const src = readComponent('RemoteComputeModal.ts');

    assert.match(src, /private connectPollTimer:\s*number\s*\|\s*null\s*=\s*null/);
    assert.match(src, /private connectAbort:\s*AbortController\s*\|\s*null\s*=\s*null/);
    assert.match(src, /private clearTimersAndAbort\(\):\s*void/);
    assert.match(src, /clearTimersAndAbort\(\):[\s\S]*?window\.clearTimeout\(this\.previewTimer\)/);
    assert.match(src, /clearTimersAndAbort\(\):[\s\S]*?window\.clearInterval\(this\.connectPollTimer\)/);
    assert.match(src, /clearTimersAndAbort\(\):[\s\S]*?this\.connectAbort\.abort\(\)/);

    assert.match(src, /close\([^)]*\):\s*void\s*\{\s*this\.clearTimersAndAbort\(\);/);
    assert.match(src, /destroy\(\):\s*void\s*\{[\s\S]*?this\.clearTimersAndAbort\(\);/);
    assert.match(src, /fetch\(`\$\{API_BASE\}\/api\/remote\/connect`,\s*\{[\s\S]*?signal:\s*controller\.signal/);
  });

  it('Finding #2: BrushOverlay.dispose() detaches active window pointer listeners and resets drag state', () => {
    const src = readComponent('BrushOverlay.ts');

    assert.match(src, /private abortActiveDrag:\s*\(\(\)\s*=>\s*void\)\s*\|\s*null\s*=\s*null/);
    assert.match(
      src,
      /this\.abortActiveDrag\s*=\s*\(\)\s*=>\s*\{[\s\S]*?window\.removeEventListener\('pointermove',\s*onMove\)[\s\S]*?window\.removeEventListener\('pointerup',\s*onUp\)[\s\S]*?window\.removeEventListener\('pointercancel',\s*onCancel\)[\s\S]*?this\.dragging\s*=\s*false/,
    );
    assert.match(src, /dispose\(\):\s*void\s*\{\s*this\.abortActiveDrag\?\.\(\);[\s\S]*?this\.abortActiveDrag\s*=\s*null;/);
  });

  it('Finding #3: ObsOverlayPicker.dispose() closes any active upload modal and removes its window capture keydown listener', () => {
    const src = readComponent('ObsOverlayPicker.ts');

    assert.match(src, /private closeActiveUploadModal:\s*\(\(\)\s*=>\s*void\)\s*\|\s*null\s*=\s*null/);
    assert.match(src, /this\.closeActiveUploadModal\s*=\s*disposeModal;/);
    assert.match(
      src,
      /dispose\(\):\s*void\s*\{\s*this\.closeActiveUploadModal\?\.\(\);[\s\S]*?this\.closeActiveUploadModal\s*=\s*null;/,
    );
    assert.match(src, /window\.removeEventListener\('keydown',\s*onKeyDown,\s*true\)/);
  });

  it('Finding #4: All 10 science modals clear their debounced fetch timers on close() and destroy()', () => {
    const cases: Array<{ file: string; timers: string[]; destroyCallsClose: boolean }> = [
      { file: 'DustPolarizationModal.ts', timers: ['fetchTimer'], destroyCallsClose: true },
      { file: 'FrbTomographyModal.ts', timers: ['debounceTimer'], destroyCallsClose: true },
      { file: 'GalacticDynamicsModal.ts', timers: ['fetchTimer'], destroyCallsClose: true },
      { file: 'IgmEorModal.ts', timers: ['debounceTimer'], destroyCallsClose: false },
      { file: 'LyaMcrtModal.ts', timers: ['debounceTimer'], destroyCallsClose: true },
      { file: 'MockSpsModal.ts', timers: ['fetchTimer', 'sspTimer'], destroyCallsClose: true },
      { file: 'DmHaloLabModal.ts', timers: ['mlDebounceTimer'], destroyCallsClose: false },
      { file: 'JwstAlmaModal.ts', timers: ['zDebounceTimer'], destroyCallsClose: false },
      { file: 'LensingPhaseSpaceModal.ts', timers: ['lensDebounceTimer'], destroyCallsClose: false },
      { file: 'ShocksCavitiesModal.ts', timers: ['cavDebounceTimer', 'rpsDebounceTimer'], destroyCallsClose: false },
    ];

    for (const c of cases) {
      const src = readComponent(c.file);
      const closeMatch = src.match(/(?:public\s+)?close\([^)]*\):\s*void\s*\{([\s\S]*?)\n  \}/);
      assert.ok(closeMatch, `${c.file}: expected close() method`);
      const closeBody = closeMatch[1];

      const destroyMatch = src.match(/(?:public\s+)?destroy\(\):\s*void\s*\{([\s\S]*?)\n  \}/);
      assert.ok(destroyMatch, `${c.file}: expected destroy() method`);
      const destroyBody = destroyMatch[1];

      for (const timer of c.timers) {
        const clearRe = new RegExp(`window\\.clearTimeout\\(this\\.${timer}\\)`);
        const nullRe = new RegExp(`this\\.${timer}\\s*=\\s*null`);
        assert.match(closeBody, clearRe, `${c.file}: close() must clearTimeout(this.${timer})`);
        assert.match(closeBody, nullRe, `${c.file}: close() must reset this.${timer} = null`);
        if (c.destroyCallsClose) {
          assert.match(destroyBody, /this\.close\(\{\s*silent:\s*true\s*\}\)/, `${c.file}: destroy() must call close()`);
        } else {
          assert.match(destroyBody, clearRe, `${c.file}: destroy() must clearTimeout(this.${timer})`);
          assert.match(destroyBody, nullRe, `${c.file}: destroy() must reset this.${timer} = null`);
        }
      }
    }
  });

  it('Finding #5: TopHeader retains all store subscriptions, uses removable window listeners, and implements destroy()', () => {
    const src = readComponent('TopHeader.ts');

    assert.ok(!/window\.addEventListener\(\s*'click'\s*,\s*\(/.test(src), 'TopHeader must not attach anonymous window click listener');
    assert.ok(!/window\.addEventListener\(\s*'keydown'\s*,\s*\(/.test(src), 'TopHeader must not attach anonymous window keydown listener');
    assert.match(src, /this\.unsubStore\s*=\s*store\.subscribe\(/);
    assert.match(src, /this\.unsubSound\s*=\s*uisfx\.subscribe\(/);
    assert.match(src, /this\.unsubMacro\s*=\s*macroStore\.subscribe\(/);
    assert.match(src, /this\.unsubSettings\s*=\s*settingsStore\.subscribe\(/);
    assert.match(src, /window\.addEventListener\('click',\s*this\.onWindowClick\)/);
    assert.match(src, /window\.addEventListener\('keydown',\s*this\.onWindowKeyDown\)/);
    assert.match(src, /destroy\(\):\s*void\s*\{[\s\S]*?this\.unsubStore\?\.\(\)[\s\S]*?this\.unsubSound\?\.\(\)[\s\S]*?this\.unsubMacro\?\.\(\)[\s\S]*?this\.unsubSettings\?\.\(\)[\s\S]*?window\.removeEventListener\('click',\s*this\.onWindowClick\)[\s\S]*?window\.removeEventListener\('keydown',\s*this\.onWindowKeyDown\)[\s\S]*?this\.workspaceBar\?\.destroy\(\)[\s\S]*?this\.el\.remove\(\)/);
  });

  it('Finding #6: SplitPane cleans up storage listener, drag pointer listeners, store subscription, and resize timers in destroy()', () => {
    const src = readComponent('SplitPane.ts');

    assert.ok(!/window\.addEventListener\(\s*'storage'\s*,\s*\(/.test(src), 'SplitPane must not attach anonymous window storage listener');
    assert.match(src, /this\.unsubStore\s*=\s*store\.subscribe\(/);
    assert.match(src, /window\.addEventListener\('storage',\s*this\.onWindowStorage\)/);
    assert.match(src, /private resizeTimer:\s*number\s*\|\s*null\s*=\s*null/);
    assert.match(src, /private resizeRaf:\s*number\s*\|\s*null\s*=\s*null/);
    assert.match(src, /clearResizeTimer\(\):[\s\S]*?clearTimeout\)\(this\.resizeTimer\)/);
    assert.match(src, /clearResizeRaf\(\):[\s\S]*?cancelAnimationFrame\(this\.resizeRaf\)/);
    assert.match(src, /destroy\(\):\s*void\s*\{[\s\S]*?this\.abortActiveDrag\?\.\(\)[\s\S]*?this\.clearResizeTimer\(\)[\s\S]*?this\.clearResizeRaf\(\)[\s\S]*?this\.unsubStore\?\.\(\)[\s\S]*?window\.removeEventListener\('storage',\s*this\.onWindowStorage\)[\s\S]*?this\.el\.remove\(\)/);
  });

  it('Finding #7: ReboundToolkitModal implements destroy() and CloudyToolkitModal unsubscribes store in destroy()', () => {
    const rebound = readComponent('ReboundToolkitModal.ts');
    assert.match(rebound, /this\.unsubStore\s*=\s*store\.subscribe\(/);
    assert.match(rebound, /destroy\(\):\s*void\s*\{[\s\S]*?this\.close\(\{\s*silent:\s*true\s*\}\)[\s\S]*?window\.removeEventListener\('keydown',\s*this\.onKeyDown\)[\s\S]*?this\.unsubStore\?\.\(\)[\s\S]*?this\.el\.remove\(\)/);

    const cloudy = readComponent('CloudyToolkitModal.ts');
    assert.match(cloudy, /this\.unsubStore\s*=\s*store\.subscribe\(/);
    assert.match(cloudy, /destroy\(\):\s*void\s*\{[\s\S]*?this\.unsubStore\?\.\(\)[\s\S]*?this\.unsubSettings\?\.\(\)[\s\S]*?this\.el\.remove\(\)/);
  });

  it('Finding #8: ExplorerHud and ScaleRail retain subscriptions, use removable window listeners, and implement destroy()', () => {
    const hud = readComponent('ExplorerHud.ts');
    assert.ok(!/window\.addEventListener\(\s*'click'\s*,\s*\(/.test(hud), 'ExplorerHud must not attach anonymous window click listener');
    assert.match(hud, /this\.unsubStore\s*=\s*store\.subscribe\(/);
    // The beam card is event-driven (SPECTRA_CAST_EVENT) and has no refresh timer to clear.
    assert.doesNotMatch(hud, /beamRefreshTimer/);
    assert.match(hud, /window\.addEventListener\('click',\s*this\.onWindowClick\)/);
    assert.match(hud, /window\.addEventListener\(SPECTRA_CAST_EVENT,\s*this\.onSpectraCast\)/);
    assert.match(hud, /destroy\(\):\s*void\s*\{[\s\S]*?window\.removeEventListener\(SPECTRA_CAST_EVENT,\s*this\.onSpectraCast\)[\s\S]*?this\.unsubStore\?\.\(\)[\s\S]*?window\.removeEventListener\('click',\s*this\.onWindowClick\)[\s\S]*?this\.el\.remove\(\)/);

    const rail = readComponent('ScaleRail.ts');
    assert.ok(!/window\.addEventListener\(\s*'storage'\s*,\s*\(/.test(rail), 'ScaleRail must not attach anonymous window storage listener');
    assert.match(rail, /this\.unsubStore\s*=\s*store\.subscribe\(/);
    assert.match(rail, /this\.unsubShortcuts\s*=\s*shortcutsStore\.subscribe\(/);
    assert.match(rail, /window\.addEventListener\('storage',\s*this\.onWindowStorage\)/);
    assert.match(rail, /destroy\(\):\s*void\s*\{[\s\S]*?this\.unsubStore\?\.\(\)[\s\S]*?this\.unsubShortcuts\?\.\(\)[\s\S]*?window\.removeEventListener\('storage',\s*this\.onWindowStorage\)[\s\S]*?this\.el\.remove\(\)/);
  });

  it('Codex P2 regression: cached science modals mark canceled debounces dirty and re-fetch on reopen', () => {
    const dirtyChecks: Array<{ file: string; patterns: RegExp[] }> = [
      {
        file: 'DustPolarizationModal.ts',
        patterns: [/this\.pendingRefresh\s*=\s*true/, /if\s*\(this\.pendingRefresh\s*\|\|\s*!this\.synthData/],
      },
      {
        file: 'FrbTomographyModal.ts',
        patterns: [/this\.dirtyMacquart\s*=\s*true/, /this\.dirtyHalo\s*=\s*true/, /!this\.macquartData\s*\|\|\s*this\.dirtyMacquart/, /!this\.haloData\s*\|\|\s*this\.dirtyHalo/],
      },
      {
        file: 'GalacticDynamicsModal.ts',
        patterns: [/this\.pendingRefresh\s*=\s*true/, /if\s*\(this\.pendingRefresh\s*\|\|\s*!this\.data/],
      },
      {
        file: 'IgmEorModal.ts',
        patterns: [/this\.dirtyLya\s*=\s*true/, /this\.dirtyEor\s*=\s*true/, /!this\.lyaData\s*\|\|\s*this\.dirtyLya/, /!this\.eorData\s*\|\|\s*this\.dirtyEor/],
      },
      {
        file: 'JwstAlmaModal.ts',
        patterns: [/this\.pendingSedRefresh\s*=\s*true/, /else if\s*\(this\.pendingSedRefresh\)/],
      },
      {
        file: 'LensingPhaseSpaceModal.ts',
        patterns: [/this\.pendingLensRefresh\s*=\s*true/, /this\.lensingData\s*&&\s*!this\.pendingLensRefresh/],
      },
      {
        file: 'MockSpsModal.ts',
        patterns: [/this\.pendingMockRefresh\s*=\s*true/, /this\.pendingSspRefresh\s*=\s*true/, /if\s*\(this\.pendingMockRefresh\)/, /if\s*\(this\.pendingSspRefresh\)/],
      },
      {
        file: 'ShocksCavitiesModal.ts',
        patterns: [
          /this\.pendingCavRefresh\s*=\s*true/,
          /this\.pendingRpsRefresh\s*=\s*true/,
          /this\.rpsData\s*&&\s*!this\.pendingRpsRefresh/,
          /this\.cavitiesData\s*&&\s*!this\.pendingCavRefresh/,
        ],
      },
    ];

    for (const c of dirtyChecks) {
      const src = readComponent(c.file);
      for (const re of c.patterns) {
        assert.match(src, re, `${c.file}: expected ${re} to handle canceled debounce on reopen`);
      }
    }
  });
});
