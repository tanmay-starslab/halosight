import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { Window } from 'happy-dom';

import { completePendingOpenRouterOAuth } from '../aiAuth';
import { normalizeDeepLinkLabId, parseDeepLinkParams } from '../deepLinks';
import { sanitizeProjectBundleRay } from '../mainLifecycleGuards';
import { getObservatoryState, setObservedRedshift } from '../observatories';
import {
  MAX_PROJECT_BUNDLE_BYTES,
  parseProjectBundleJson,
  sanitizeProjectBundle,
  type CgsProjectBundle,
  type ProjectValidationReport,
} from '../projectBundle';
import { isWorkspaceSessionCandidate } from '../workspaceSession';
import { UndoHistoryStack } from '../../state/undoHistory';
import {
  buildMainWindowUrl,
  buildToolkitUrl,
  buildWorkspaceUrl,
} from '../../state/workspaceRouter';
import { store } from '../../state/store';

const ROOT_DIR = path.resolve(process.cwd(), 'src');

function withHappyDom<T>(fn: () => Promise<T> | T): Promise<T> {
  const prevWindow = (globalThis as Record<string, unknown>).window;
  const prevDocument = (globalThis as Record<string, unknown>).document;
  const prevHTMLElement = (globalThis as Record<string, unknown>).HTMLElement;
  const prevCustomEvent = (globalThis as Record<string, unknown>).CustomEvent;
  const prevLocalStorage = (globalThis as Record<string, unknown>).localStorage;
  const prevSessionStorage = (globalThis as Record<string, unknown>).sessionStorage;
  const prevRaf = (globalThis as Record<string, unknown>).requestAnimationFrame;

  const win = new Window({ url: 'http://localhost:5173/' });
  (globalThis as Record<string, unknown>).window = win;
  (globalThis as Record<string, unknown>).document = win.document;
  (globalThis as Record<string, unknown>).HTMLElement = win.HTMLElement;
  (globalThis as Record<string, unknown>).CustomEvent = win.CustomEvent;
  (globalThis as Record<string, unknown>).localStorage = win.localStorage;
  (globalThis as Record<string, unknown>).sessionStorage = win.sessionStorage;
  (globalThis as Record<string, unknown>).requestAnimationFrame = (cb: FrameRequestCallback) => {
    cb(0);
    return 1;
  };

  return Promise.resolve()
    .then(fn)
    .finally(() => {
      (globalThis as Record<string, unknown>).window = prevWindow;
      (globalThis as Record<string, unknown>).document = prevDocument;
      (globalThis as Record<string, unknown>).HTMLElement = prevHTMLElement;
      (globalThis as Record<string, unknown>).CustomEvent = prevCustomEvent;
      (globalThis as Record<string, unknown>).localStorage = prevLocalStorage;
      (globalThis as Record<string, unknown>).sessionStorage = prevSessionStorage;
      (globalThis as Record<string, unknown>).requestAnimationFrame = prevRaf;
      win.close();
    });
}

describe('R12 #1784 Finding 1: Undo/Redo redo-stack preservation & sightline restore across object switches', () => {
  it('preserves redo stack when programmatic right-tab restore fires click during undo', async () => {
    const stack = new UndoHistoryStack(50);
    const queuedRafs: Array<() => void> = [];
    let suppressDepth = 0;

    stack.push({
      scale: 'CGM',
      objectId: 'obj-a',
      objectLabel: 'Obj A',
      sightlineIdx: 2,
      sightlineId: 'sl-2',
      rightTab: 'spectra',
      splitMode: 'split',
    });
    stack.push({
      scale: 'CGM',
      objectId: 'obj-a',
      objectLabel: 'Obj A',
      sightlineIdx: 2,
      sightlineId: 'sl-2',
      rightTab: 'analysis',
      splitMode: 'split',
    });

    const onRightTabClick = (tab: 'spectra' | 'analysis' | 'detectability') => {
      if (stack.isRestoring() || suppressDepth > 0) return;
      queuedRafs.push(() => {
        if (stack.isRestoring() || suppressDepth > 0) return;
        stack.push({
          scale: 'CGM',
          objectId: 'obj-a',
          objectLabel: 'Obj A',
          rightTab: tab,
          splitMode: 'split',
        });
      });
    };

    const snap = stack.undo();
    assert.ok(snap);
    assert.equal(stack.canRedo(), true);

    await stack.runWithoutRecording(async () => {
      suppressDepth += 1;
      try {
        onRightTabClick(snap.rightTab);
      } finally {
        suppressDepth = Math.max(0, suppressDepth - 1);
      }
    });

    for (const cb of queuedRafs) cb();
    assert.equal(queuedRafs.length, 0);
    assert.equal(stack.canRedo(), true, 'redo stack must not be wiped by post-restore rAF');
    assert.equal(stack.peekRedo()?.rightTab, 'analysis');
  });

  it('main.ts and SpectraPane wire silent right-tab restore, pending sightline queue, and sightline clear', () => {
    const mainSrc = fs.readFileSync(path.join(ROOT_DIR, 'main.ts'), 'utf8');
    const spectraSrc = fs.readFileSync(path.join(ROOT_DIR, 'components', 'SpectraPane.ts'), 'utf8');

    assert.match(mainSrc, /setActiveRightTab\(spectra\.el,\s*snap\.rightTab,\s*\{\s*silent:\s*true\s*\}\)/);
    assert.match(mainSrc, /if\s*\(\s*undoStack\.isRestoring\(\)\s*\|\|\s*suppressRightTabUndoDepth\s*>\s*0\s*\)\s*return;/);
    assert.match(mainSrc, /spectra\.clearPendingHostedSightline\(\)/);
    assert.match(mainSrc, /store\.selectSightline\(null\)/);
    assert.match(spectraSrc, /private pendingHostedSelection:/);
    assert.match(spectraSrc, /this\.flushPendingHostedSelection\(/);
  });
});

describe('R12 #1784 Finding 2: sanitizeProjectBundle aligns with Rust limits and never leaves stale SHA-256 fingerprints', () => {
  it('preserves multiline notes (>1000 chars), elevation_deg=90, redshift=30, 18+ ions, and valid fingerprint', () => {
    const multilineNotes = `${'Line 1\twith tab\nLine 2\n'}${'X'.repeat(1500)}`;
    const ions18 = Array.from({ length: 18 }, (_, i) => `Ion${i + 1}`);
    const validFp = 'a'.repeat(64);

    const { bundle, warnings } = sanitizeProjectBundle({
      schema_version: '1.0',
      app_version: '0.8.2',
      title: 'T'.repeat(150),
      author: 'A'.repeat(110),
      notes: multilineNotes,
      created_utc: '2026-12-06T00:00:00Z',
      ui_mode: 'research',
      theme: 'dark',
      dataset: {
        id: 'tng50-472',
        simulation_code: 'TNG50-1',
        halo_id: 'Subhalo 472',
        redshift: 30,
      },
      viewport: {
        layer: 'OVI',
        palette: 'inferno',
        stretch: 'log',
        azimuth_deg: 45,
        elevation_deg: 90,
        zoom_kpc: 1e6,
        adaptive_svo_enabled: true,
      },
      sightline: {
        enabled: true,
        impact_kpc: 50_000,
        angle_deg: 45,
        ions: ions18,
      },
      active_lab: { lab_id: 'upstream-rt', preset_id: 'default' },
      tags: ['cgm', 'tng50'],
      fingerprint: validFp,
    });

    assert.deepEqual(warnings, []);
    assert.equal(bundle.title.length, 150);
    assert.equal(bundle.author.length, 110);
    assert.equal(bundle.notes, multilineNotes);
    assert.ok(bundle.notes.includes('\n') && bundle.notes.includes('\t'));
    assert.equal(bundle.dataset.redshift, 30);
    assert.equal(bundle.viewport.elevation_deg, 90);
    assert.equal(bundle.viewport.zoom_kpc, 1e6);
    assert.equal(bundle.sightline.impact_kpc, 50_000);
    assert.equal(bundle.sightline.ions.length, 18);
    assert.deepEqual(bundle.active_lab, { lab_id: 'upstream-rt', preset_id: 'default' });
    assert.equal(bundle.fingerprint, validFp);
  });

  it('clears stale fingerprint when sanitizeProjectBundle mutates or clamps any field', () => {
    const { bundle, warnings } = sanitizeProjectBundle({
      title: 'Overlong',
      dataset: { id: 'x', simulation_code: 'TNG', halo_id: '1', redshift: 99 },
      fingerprint: 'b'.repeat(64),
    });
    assert.ok(warnings.length > 0);
    assert.equal(bundle.dataset.redshift, 30);
    assert.equal(bundle.fingerprint, '');
  });

  it('ProjectBundleModal keeps server-validated report.normalized intact and clears fingerprint in applyMacroParams', async () => {
    await withHappyDom(async () => {
      const { ProjectBundleModal } = await import('../../components/ProjectBundleModal');
      const serverNormalized: CgsProjectBundle = {
        schema_version: '1.0',
        app_version: '0.8.2',
        title: 'Server Verified Bundle',
        author: 'A'.repeat(115),
        notes: `Line 1\nLine 2\tTab\n${'N'.repeat(1200)}`,
        created_utc: '2026-12-06T00:00:00Z',
        ui_mode: 'research',
        theme: 'dark',
        dataset: { id: 'native-tng50-472', simulation_code: 'TNG50-1', halo_id: '472', redshift: 25 },
        viewport: {
          layer: 'OVI',
          palette: 'inferno',
          stretch: 'asinh',
          azimuth_deg: 30,
          elevation_deg: 90,
          zoom_kpc: 500000,
          adaptive_svo_enabled: true,
        },
        sightline: {
          enabled: true,
          impact_kpc: 42000,
          angle_deg: 30,
          ions: Array.from({ length: 18 }, (_, i) => `I${i}`),
        },
        active_lab: { lab_id: 'custom-server-lab', preset_id: 'p1' },
        tags: ['t1', 't2'],
        fingerprint: 'c'.repeat(64),
      };

      const fakeReport: ProjectValidationReport = {
        valid: true,
        schema_compatible: true,
        fingerprint_verified: true,
        fingerprint_status: 'verified',
        tamper_detected: false,
        computed_fingerprint: 'c'.repeat(64),
        short_fnv1a: 'abcd1234',
        deep_link_query: '?mode=research',
        errors: [],
        warnings: [],
        normalized: serverNormalized,
        reproducibility: {
          fingerprint: 'c'.repeat(64),
          short_fnv1a: 'abcd1234',
          methods_text: 'Methods',
          bibtex: '@misc{}',
          markdown: '# Methods',
          suite_citation_key: 'TNG50',
        },
      };

      const prevFetch = globalThis.fetch;
      let applied: CgsProjectBundle | null = null;
      (globalThis as Record<string, unknown>).fetch = async () => ({
        ok: true,
        status: 200,
        json: async () => fakeReport,
      });

      try {
        const modal = new ProjectBundleModal({
          captureCurrentBundle: () => sanitizeProjectBundle({}).bundle,
          applyProjectBundle: (b) => {
            applied = b;
          },
          onCopyText: async () => true,
        });

        const fakeFile = {
          name: 'verified.cgsproj.json',
          size: 512,
          text: async () => JSON.stringify(serverNormalized),
        } as unknown as File;

        await (modal as unknown as { handleImportFile: (f: File) => Promise<void> }).handleImportFile(fakeFile);

        assert.ok(applied, 'applyProjectBundle must be invoked');
        assert.deepEqual(applied, serverNormalized, 'server-validated bundle must not be re-mutated');

        modal.applyMacroParams({ suite: 'FIRE-2', scale: 'CGM' });
        const draftAfterMacro = (modal as unknown as { draftBundle: CgsProjectBundle }).draftBundle;
        assert.equal(draftAfterMacro.fingerprint, '', 'applyMacroParams must clear stale fingerprint');
      } finally {
        globalThis.fetch = prevFetch;
      }
    });
  });
});

describe('R12 #1784 Finding 3: File-size byte caps on project, session, and VO imports + bounded favorites', () => {
  it('parseProjectBundleJson rejects payloads larger than MAX_PROJECT_BUNDLE_BYTES', () => {
    const oversized = `{"notes":"${'A'.repeat(MAX_PROJECT_BUNDLE_BYTES + 128)}"}`;
    const res = parseProjectBundleJson(oversized);
    assert.equal(res.ok, false);
    if (!res.ok) {
      assert.match(res.error, /exceeds maximum allowed size/i);
    }
  });

  it('ProjectBundleModal.handleImportFile, ExportModal.handleSessionFileSelected, and VoInteropModal.restoreFromFile reject >10 MiB files before file.text()', async () => {
    await withHappyDom(async () => {
      const { ProjectBundleModal } = await import('../../components/ProjectBundleModal');
      const { ExportModal } = await import('../../components/ExportModal');
      const { VoInteropModal } = await import('../../components/VoInteropModal');

      let textCalled = 0;
      const hugeFile = {
        name: 'huge.cgsproj.json',
        size: 11 * 1024 * 1024,
        text: async () => {
          textCalled += 1;
          return '{}';
        },
      } as unknown as File;

      const pbModal = new ProjectBundleModal({
        captureCurrentBundle: () => sanitizeProjectBundle({}).bundle,
        applyProjectBundle: () => {},
        onCopyText: async () => true,
      });
      await (pbModal as unknown as { handleImportFile: (f: File) => Promise<void> }).handleImportFile(hugeFile);
      assert.equal(textCalled, 0, 'ProjectBundleModal must reject oversized file before calling file.text()');

      const expModal = new ExportModal({
        getContext: () => ({} as never),
        onImportSession: async () => {},
      });
      await (expModal as unknown as { handleSessionFileSelected: (f: File) => Promise<void> }).handleSessionFileSelected(hugeFile);
      assert.equal(textCalled, 0, 'ExportModal must reject oversized file before calling file.text()');

      const voModal = new VoInteropModal({
        getContext: () => ({} as never),
        onImportSession: async () => {},
      });
      await (voModal as unknown as { restoreFromFile: (f: File) => Promise<void> }).restoreFromFile(hugeFile);
      assert.equal(textCalled, 0, 'VoInteropModal must reject oversized file before calling file.text()');
    });
  });

  it('handleImportSessionAction bounds favorites count and entry length in localStorage', async () => {
    await withHappyDom(async () => {
      const { handleImportSessionAction } = await import('../sessionBundleDispatcher');
      const { readFavoriteIds } = await import('../appOrchestration');

      const hugeFavs = Array.from({ length: 400 }, (_, i) => `fav-${i}-${'x'.repeat(200)}`);
      const fakeHost = {
        spectra: {
          el: document.createElement('div'),
          hydrateAnalysisCatalogForRef: () => {},
        } as never,
        split: { setRatio: () => {} } as never,
        setActiveRightTab: () => {},
        applyAnalysisSessionState: () => {},
        showToast: () => {},
      };

      await handleImportSessionAction(fakeHost, { favorites: hugeFavs });
      const saved = readFavoriteIds();
      assert.equal(saved.length, 256);
      assert.ok(saved.every((id) => id.length <= 128));
    });
  });
});

describe('R12 #1784 Finding 4: Bundle restore applies zoom/SVO/stretch/redshift and aligns ray bounds', () => {
  it('sanitizeProjectBundleRay aligns bounds with store.ts ([0, 0.95], [5, 175]) and falls back to viewport.azimuth_deg', () => {
    const res = sanitizeProjectBundleRay(
      {
        sightline: { enabled: true, impact_kpc: 0.0 },
        viewport: { azimuth_deg: 123, elevation_deg: 85 },
      },
      100,
    );
    assert.equal(res.rayPatch.impactB, 0);
    assert.equal(res.rayPatch.azimuthDeg, 123);
    assert.equal(res.rayPatch.inclinationDeg, 5);

    const upper = sanitizeProjectBundleRay(
      {
        sightline: { enabled: true, impact_kpc: 95, angle_deg: 400 },
        viewport: { elevation_deg: -85 },
      },
      100,
    );
    assert.equal(upper.rayPatch.impactB, 0.95);
    assert.equal(upper.rayPatch.azimuthDeg, 40);
    assert.equal(upper.rayPatch.inclinationDeg, 175);
  });

  it('applyProjectBundle restores zoom_kpc, adaptive_svo_enabled, stretch, and redshift', async () => {
    await withHappyDom(async () => {
      const { createProjectBundleHandlers } = await import('../sessionBundleDispatcher');
      const prevObsZ = getObservatoryState().zObs;
      let adaptiveSvoState: boolean | null = null;
      const handlers = createProjectBundleHandlers({
        spectra: { getActiveSpectra: () => [] } as never,
        isAdaptiveLodOpen: () => Boolean(adaptiveSvoState),
        setAdaptiveLodOpen: (open) => {
          adaptiveSvoState = open;
        },
        setUiMode: () => {},
        applyLayerFromParam: () => {},
        applyPaletteFromParam: () => {},
        openLabByDeepLinkId: () => false,
        activateWorkspace: () => {},
      });

      const curObj = store.get().activeObject;
      const bundle = sanitizeProjectBundle({
        dataset: { id: curObj.id, simulation_code: curObj.suite, halo_id: curObj.name, redshift: 2.35 },
        viewport: {
          layer: 'OVI',
          palette: 'inferno',
          stretch: 'asinh',
          azimuth_deg: 15,
          elevation_deg: 20,
          zoom_kpc: 42,
          adaptive_svo_enabled: true,
        },
        sightline: { enabled: true, impact_kpc: 0, angle_deg: 15, ions: ['OVI'] },
      }).bundle;

      try {
        await handlers.applyProjectBundle(bundle, { openLab: false });
        assert.equal(adaptiveSvoState, true);
        assert.equal(store.get().transfer.stretch, 'asinh');
        assert.equal(store.get().ray.impactB, 0);
        assert.equal(getObservatoryState().zObs, 2.35);
        assert.ok(store.get().zoomHalfExtent > 0);
      } finally {
        setObservedRedshift(prevObsZ);
      }
    });
  });
});

describe('R12 #1784 Finding 5: isWorkspaceSessionCandidate inspects top-level schema field', () => {
  it('does not misroute .cgsproj.json files whose notes/title mention "halosight.workspace-session"', () => {
    const projectJson = JSON.stringify({
      schema_version: '1.0',
      title: 'Comparison with "halosight.workspace-session"',
      notes: 'Exported alongside a "halosight.workspace-session" snapshot',
      tags: ['halosight.workspace-session'],
    });
    assert.equal(isWorkspaceSessionCandidate('comparison.cgsproj.json', projectJson), false);
    assert.equal(isWorkspaceSessionCandidate('comparison.json', projectJson), false);

    const sessionJson = JSON.stringify({
      schema: 'halosight.workspace-session',
      schemaVersion: 1,
    });
    assert.equal(isWorkspaceSessionCandidate('session.json', sessionJson), true);
    assert.equal(isWorkspaceSessionCandidate('session.halosight.json', '{}'), true);
  });
});

describe('R12 #1784 Finding 6: Strip live_token and code from pop-out URLs & unconsumed OAuth ?code=', () => {
  it('strips live_token and code in buildWorkspaceUrl, buildToolkitUrl, and buildMainWindowUrl', () => {
    const base = 'https://halosight.app/?live_token=secret123&code=oauth_xyz&dataset=tng50';
    const wsUrl = buildWorkspaceUrl('spectra', base, { popout: true });
    assert.equal(wsUrl.includes('live_token'), false);
    assert.equal(wsUrl.includes('code='), false);
    assert.ok(wsUrl.includes('workspace=spectra'));
    assert.ok(wsUrl.includes('popout=1'));

    const tkUrl = buildToolkitUrl('cloudy', base);
    assert.equal(tkUrl.includes('live_token'), false);
    assert.equal(tkUrl.includes('code='), false);
    assert.ok(tkUrl.includes('toolkit=cloudy'));

    const mainUrl = buildMainWindowUrl(base);
    assert.equal(mainUrl.includes('live_token'), false);
    assert.equal(mainUrl.includes('code='), false);

    // Fallback relative URL branch
    const relWs = buildWorkspaceUrl('cgm', '/app?live_token=tok&code=abc#hash');
    assert.equal(relWs.includes('live_token'), false);
    assert.equal(relWs.includes('code='), false);
    const relTk = buildToolkitUrl('cloudy', '/app?live_token=tok&code=abc#hash');
    assert.equal(relTk.includes('live_token'), false);
    assert.equal(relTk.includes('code='), false);
  });

  it('completePendingOpenRouterOAuth strips ?code= even when no PKCE verifier exists', async () => {
    let replacedUrl: string | null = null;
    const res = await completePendingOpenRouterOAuth({
      locationSearch: '?code=stale_oauth_code&dataset=tng50',
      locationHref: 'https://halosight.app/?code=stale_oauth_code&dataset=tng50',
      replaceUrl: (nextUrl) => {
        replacedUrl = nextUrl;
      },
    });
    assert.equal(res.status, 'idle');
    assert.equal(replacedUrl, 'https://halosight.app/?dataset=tng50');
  });
});

describe('R12 #1784 Finding 7: upstream-rt deep-link alias & main.ts parseDeepLinkParams usage', () => {
  it('recognizes upstream-rt and upstream-rt-workbench in normalizeDeepLinkLabId and parseDeepLinkParams', () => {
    assert.equal(normalizeDeepLinkLabId('upstream-rt'), 'upstream-rt');
    assert.equal(normalizeDeepLinkLabId('upstream-rt-workbench'), 'upstream-rt');

    const parsed = parseDeepLinkParams('?lab=upstream-rt&uiMode=explorer&preset=radmc_disk');
    assert.equal(parsed.lab, 'upstream-rt');
    assert.equal(parsed.mode, 'explorer');
    assert.equal(parsed.preset, 'radmc_disk');
  });

  it('main.ts routes boot deep-link parsing through parseDeepLinkParams()', () => {
    const mainSrc = fs.readFileSync(path.join(ROOT_DIR, 'main.ts'), 'utf8');
    assert.match(mainSrc, /const deep = parseDeepLinkParams\(window\.location\.search\);/);
  });
});
