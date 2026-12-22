import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { IONS_16 } from '../../data/catalog';
import { isElementFocusable, resolveModalFocusTrapTarget } from '../../lib/modalFocusTrap';
import { withDom } from '../../test/domHarness';
import { escapeHtml } from '../../utils/mathFormat';
import { ThorToolkitModal } from '../ThorToolkitModal';
import { UpstreamDynamicsWorkbenchModal } from '../UpstreamDynamicsWorkbenchModal';
import {
  encodeBytesToBase64,
  MAX_VOIGT_UPLOAD_BYTES,
  resolveIonAtomicConstants,
} from '../VoigtLabModal';

const componentsDir = resolve(process.cwd(), 'src', 'components');
const readComponent = (name: string): string => readFileSync(resolve(componentsDir, name), 'utf8');

const ALL_NON_TOOLKIT_MODALS = readdirSync(componentsDir)
  .filter(
    (f) =>
      f.endsWith('Modal.ts') &&
      !f.endsWith('ToolkitModal.ts') &&
      f !== 'TimeSeriesStudioModal.ts',
  )
  .sort();

describe('Wave 50E Remaining Non-Toolkit Science Modals — Security, Correctness, Races, Leaks & A11y', () => {
  it('Finding #1: VoigtLabModal resolves per-ion fOsc and gamma from IONS_16 instead of hardcoding O VI', () => {
    // Exact ionId lookup for every catalog transition
    for (const ion of IONS_16) {
      const resolved = resolveIonAtomicConstants(ion.id, ion.wavelengthA);
      assert.equal(resolved.fOsc, ion.fOsc, `Expected exact fOsc for ${ion.id}`);
      assert.equal(resolved.gamma, ion.gamma, `Expected exact gamma for ${ion.id}`);
    }

    // Verify major non-OVI lines do not fall back to O VI 0.1325 / 4.149e8
    const hi = resolveIonAtomicConstants('HI_1216', 1215.6701);
    assert.ok(Math.abs(hi.fOsc - 0.4164) < 1e-6);
    assert.ok(Math.abs(hi.gamma - 6.265e8) < 1e3);

    const fe = resolveIonAtomicConstants('FeXVII_15.01', 15.014);
    assert.ok(Math.abs(fe.fOsc - 2.31) < 1e-6);
    assert.ok(Math.abs(fe.gamma - 2.28e13) < 1e9);

    // Fallback by nearest wavelengthA when ionId is unknown
    const byWave = resolveIonAtomicConstants('CUSTOM_MGII', 2796.35);
    assert.ok(Math.abs(byWave.fOsc - 0.6155) < 1e-6);
    assert.ok(Math.abs(byWave.gamma - 2.625e8) < 1e3);

    // Source-level check: ingestIonSpectrum uses resolveIonAtomicConstants, not hardcoded O VI
    const src = readComponent('VoigtLabModal.ts');
    assert.match(src, /const atomic = resolveIonAtomicConstants\(spec\.ionId,\s*spec\.wavelengthA\)/);
    assert.match(src, /f_osc:\s*atomic\.fOsc/);
    assert.match(src, /gamma_s:\s*atomic\.gamma/);
  });

  it('Finding #2: BayesianAbsorberModal escapes all API-returned strings before innerHTML interpolation', () => {
    const src = readComponent('BayesianAbsorberModal.ts');
    assert.match(src, /import\s*\{[^}]*\bescapeHtml\b[^}]*\}\s*from\s*'\.\.\/utils\/mathFormat'/);

    // Preset bar attributes and label
    assert.match(src, /data-preset="\$\{escapeHtml\(p\.id\)\}"/);
    assert.match(
      src,
      /data-tooltip="\$\{escapeHtml\((?:typeof p\.description === 'string' \? p\.description : ''|p\.description)\)\}"/,
    );
    assert.match(
      src,
      />\$\{escapeHtml\((?:typeof p\.short_label === 'string' \? p\.short_label : p\.id|p\.short_label)\)\}<\/button>/,
    );

    // Predictive checks table
    assert.match(
      src,
      /<td class="is-text">\$\{escapeHtml\((?:typeof c\.label === 'string' \? c\.label : ''|c\.label)\)\}<\/td>/,
    );

    // Evidence table
    assert.match(
      src,
      /<td class="is-text">\$\{escapeHtml\((?:typeof m\.model_label === 'string' \? m\.model_label : ''|m\.model_label)\)\}/,
    );
    assert.match(
      src,
      /<td class="is-text">\$\{escapeHtml\((?:typeof m\.jeffreys_verdict === 'string' \? m\.jeffreys_verdict : ''|m\.jeffreys_verdict)\)\}<\/td>/,
    );

    // Behavioral XSS verification
    const payload = `"><img src=x onerror=alert(1)>`;
    const escaped = escapeHtml(payload);
    assert.ok(!escaped.includes('<img'));
    assert.ok(!escaped.includes('"'));
  });

  it('Finding #3: VoigtLabModal escapes diagnostic_label and line catalog labels before innerHTML interpolation', () => {
    const src = readComponent('VoigtLabModal.ts');
    assert.match(src, /import\s*\{[^}]*\bescapeHtml\b[^}]*\}\s*from\s*'\.\.\/utils\/mathFormat'/);
    assert.match(src, /<span class="\$\{cls\}">\$\{escapeHtml\(this\.aodResult\.diagnostic_label\)\}<\/span>/);
    assert.match(src, /<td style="font-weight:600;">\$\{escapeHtml\(m\.line\.label\)\}<\/td>/);
  });

  it('Finding #4: VoigtLabModal enforces a 16 MB upload guard and uses chunked O(N) base64 encoding', () => {
    assert.equal(MAX_VOIGT_UPLOAD_BYTES, 16 * 1024 * 1024);

    // Verify chunked base64 encoder round-trips cleanly via atob across multi-chunk payloads (> 64 KB)
    const size = 100_000;
    const bytes = new Uint8Array(size);
    for (let i = 0; i < size; i += 1) {
      bytes[i] = (i * 31 + 7) & 0xff;
    }
    const encoded = encodeBytesToBase64(bytes);
    const decoded = atob(encoded);
    assert.equal(decoded.length, bytes.length);
    for (let i = 0; i < bytes.length; i += 1) {
      assert.equal(decoded.charCodeAt(i), bytes[i]);
    }

    // Empty array edge case
    assert.equal(encodeBytesToBase64(new Uint8Array(0)), '');

    // Source-level check: size guard precedes arrayBuffer/text and uses encodeBytesToBase64
    const src = readComponent('VoigtLabModal.ts');
    assert.match(src, /if\s*\(file\.size\s*>\s*MAX_VOIGT_UPLOAD_BYTES\)/);
    assert.match(src, /payload\.fits_base64\s*=\s*encodeBytesToBase64\(bytes\)/);
    assert.ok(
      !src.includes('bin += String.fromCharCode(bytes[i])'),
      'VoigtLabModal must not use byte-by-byte string concatenation for base64 encoding',
    );
  });

  it('Finding #5: IfuViewerModal guards loadCube, refreshMoments, and fetchSpaxel with AbortControllers and sequence counters', () => {
    const src = readComponent('IfuViewerModal.ts');

    assert.match(src, /private loadAbort:\s*AbortController\s*\|\s*null\s*=\s*null/);
    assert.match(src, /private momentsAbort:\s*AbortController\s*\|\s*null\s*=\s*null/);
    assert.match(src, /private spaxelAbort:\s*AbortController\s*\|\s*null\s*=\s*null/);
    assert.match(src, /private loadSeq\s*=\s*0/);
    assert.match(src, /private momentsSeq\s*=\s*0/);
    assert.match(src, /private spaxelSeq\s*=\s*0/);

    const fetchMatches = src.match(/await fetch\(/g) ?? [];
    assert.equal(fetchMatches.length, 3, 'Expected 3 fetch() calls in IfuViewerModal');
    const signalMatches = src.match(/signal:\s*controller\.signal/g) ?? [];
    assert.equal(signalMatches.length, 3, 'All 3 fetch() calls in IfuViewerModal must pass signal');

    assert.match(src, /close\([^)]*\):[\s\S]*?this\.abortPendingRequests\(\)/);
    assert.match(src, /dispose\(\):[\s\S]*?this\.abortPendingRequests\(\)/);
    assert.match(src, /destroy\(\):\s*void/);
  });

  it('Finding #6: ArchiveCollectorModal guards all 7 fetch endpoints with per-op AbortControllers, generation counters, and busy gating', () => {
    const src = readComponent('ArchiveCollectorModal.ts');

    const fetchMatches = src.match(/await fetch\(/g) ?? [];
    assert.equal(fetchMatches.length, 7, 'Expected 7 fetch() call sites in ArchiveCollectorModal');
    const signalMatches = src.match(/signal:\s*controller\.signal/g) ?? [];
    assert.equal(signalMatches.length, 7, 'All 7 fetch() calls in ArchiveCollectorModal must pass signal');

    assert.match(src, /private opAborts\s*=\s*new Map<string,\s*AbortController>\(\)/);
    assert.match(src, /private opGenerations\s*=\s*new Map<string,\s*number>\(\)/);
    assert.match(src, /private busyGeneration\s*=\s*0/);
    assert.match(src, /close\([^)]*\):[\s\S]*?this\.abortAllOps\(\)/);
    assert.match(src, /destroy\(\):[\s\S]*?this\.abortAllOps\(\)/);
  });

  it('Finding #7: All non-toolkit science modals disconnect ResizeObserver, retain store.subscribe unsubscribe, and implement destroy()', () => {
    assert.ok(ALL_NON_TOOLKIT_MODALS.length >= 65, `Expected >= 65 non-toolkit modals, found ${ALL_NON_TOOLKIT_MODALS.length}`);

    const roViolations: string[] = [];
    const subViolations: string[] = [];

    for (const file of ALL_NON_TOOLKIT_MODALS) {
      const src = readComponent(file);
      if (src.includes('new ResizeObserver')) {
        if (!src.includes('.disconnect()') || !/\bdestroy\s*\(\s*\)/.test(src)) {
          roViolations.push(file);
        }
      }
      if (src.includes('store.subscribe(')) {
        if (!/=\s*store\.subscribe\(/.test(src) || !/\bdestroy\s*\(\s*\)/.test(src)) {
          subViolations.push(file);
        }
      }
    }

    assert.deepEqual(roViolations, [], `ResizeObserver leaks in: ${roViolations.join(', ')}`);
    assert.deepEqual(subViolations, [], `store.subscribe() leaks in: ${subViolations.join(', ')}`);
  });

  it('Finding #8: All non-toolkit dialog modals toggle aria-hidden and trap Tab/Shift+Tab focus cleanly', () => {
    // Pure focus-trap target resolution tests
    assert.equal(resolveModalFocusTrapTarget([], null, false, false), 'container');
    assert.equal(resolveModalFocusTrapTarget(['a', 'b', 'c'], null, false, false), 'a');
    assert.equal(resolveModalFocusTrapTarget(['a', 'b', 'c'], null, false, true), 'c');
    assert.equal(resolveModalFocusTrapTarget(['a', 'b', 'c'], 'c', true, false), 'a');
    assert.equal(resolveModalFocusTrapTarget(['a', 'b', 'c'], 'a', true, true), 'c');
    assert.equal(resolveModalFocusTrapTarget(['a', 'b', 'c'], 'b', true, false), null);
    assert.equal(resolveModalFocusTrapTarget(['a', 'b', 'c'], 'b', true, true), null);

    const ariaHiddenViolations: string[] = [];
    const trapViolations: string[] = [];

    for (const file of ALL_NON_TOOLKIT_MODALS) {
      const src = readComponent(file);
      const isDialog =
        src.includes('role="dialog"') ||
        src.includes("setAttribute('role', 'dialog')") ||
        src.includes('aria-modal');
      if (isDialog && !src.includes('aria-hidden')) {
        ariaHiddenViolations.push(file);
      }
      if (!/key\s*===\s*['"]Tab['"]|ModalFocusTrap|resolveFocusTrapTarget/.test(src)) {
        trapViolations.push(file);
      }
    }

    assert.deepEqual(ariaHiddenViolations, [], `Missing aria-hidden in: ${ariaHiddenViolations.join(', ')}`);
    assert.deepEqual(trapViolations, [], `Missing focus trap in: ${trapViolations.join(', ')}`);
  });

  it('Codex P2: isElementFocusable excludes controls inside CSS-hidden ancestors (display:none / visibility:hidden)', () => {
    const origGetComputedStyle = globalThis.getComputedStyle;
    const styleMap = new Map<unknown, { display: string; visibility: string }>();
    const makeNode = (
      style: { display: string; visibility: string },
      parent: HTMLElement | null = null,
    ): HTMLElement => {
      const node = {
        hidden: false,
        disabled: false,
        parentElement: parent,
        getAttribute: () => null,
        closest: () => null,
      } as unknown as HTMLElement;
      styleMap.set(node, style);
      return node;
    };

    try {
      (globalThis as unknown as { getComputedStyle: (el: unknown) => { display: string; visibility: string } }).getComputedStyle =
        (el: unknown) => styleMap.get(el) ?? { display: 'block', visibility: 'visible' };

      const dialog = makeNode({ display: 'flex', visibility: 'visible' });
      const activePane = makeNode({ display: 'block', visibility: 'visible' }, dialog);
      const hiddenPane = makeNode({ display: 'none', visibility: 'visible' }, dialog);
      const invisPane = makeNode({ display: 'block', visibility: 'hidden' }, dialog);

      const visibleBtn = makeNode({ display: 'inline-block', visibility: 'visible' }, activePane);
      const btnInHiddenPane = makeNode({ display: 'inline-block', visibility: 'visible' }, hiddenPane);
      const btnInInvisPane = makeNode({ display: 'inline-block', visibility: '' }, invisPane);

      assert.equal(isElementFocusable(visibleBtn, dialog), true);
      assert.equal(isElementFocusable(btnInHiddenPane, dialog), false);
      assert.equal(isElementFocusable(btnInInvisPane, dialog), false);
    } finally {
      if (origGetComputedStyle) {
        globalThis.getComputedStyle = origGetComputedStyle;
      } else {
        delete (globalThis as unknown as { getComputedStyle?: unknown }).getComputedStyle;
      }
    }
  });

  it('aborts in-flight fetches on close() in ThorToolkitModal and UpstreamDynamicsWorkbenchModal', async () => {
    await withDom(async ({ document }) => {
      const prevFetch = globalThis.fetch;
      const recordedSignals: AbortSignal[] = [];
      let pendingRejects: Array<(err: unknown) => void> = [];

      globalThis.fetch = ((_url: unknown, init?: RequestInit) => {
        if (init?.signal) recordedSignals.push(init.signal);
        return new Promise<Response>((_res, rej) => {
          pendingRejects.push(rej);
        });
      }) as typeof fetch;

      try {
        // 1. ThorToolkitModal
        recordedSignals.length = 0;
        pendingRejects = [];
        const thor = new ThorToolkitModal();
        document.body.appendChild(thor.el);
        thor.open();
        assert.ok(recordedSignals.length >= 2, 'ThorToolkitModal must pass AbortSignals to status and run fetches');
        assert.ok(recordedSignals.every((s) => !s.aborted));
        thor.close({ silent: true });
        assert.ok(recordedSignals.every((s) => s.aborted), 'ThorToolkitModal.close() must abort all in-flight requests');
        for (const rej of pendingRejects) rej(new Error('late thor error'));
        await new Promise((r) => setTimeout(r, 15));
        assert.equal((thor as unknown as { errorMsg: unknown }).errorMsg, null);
        thor.destroy();

        // 2. UpstreamDynamicsWorkbenchModal
        recordedSignals.length = 0;
        pendingRejects = [];
        const udw = new UpstreamDynamicsWorkbenchModal();
        document.body.appendChild(udw.el);
        udw.open();
        assert.ok(recordedSignals.length >= 2, 'UpstreamDynamicsWorkbenchModal must pass AbortSignals to status and run fetches');
        assert.ok(recordedSignals.every((s) => !s.aborted));
        udw.close({ silent: true });
        assert.ok(
          recordedSignals.every((s) => s.aborted),
          'UpstreamDynamicsWorkbenchModal.close() must abort status and run fetches',
        );
        for (const rej of pendingRejects) rej(new Error('late dynamics error'));
        await new Promise((r) => setTimeout(r, 15));
        assert.equal((udw as unknown as { errorBanner: unknown }).errorBanner, null);
        udw.destroy();
      } finally {
        globalThis.fetch = prevFetch;
      }
    });
  });
});
