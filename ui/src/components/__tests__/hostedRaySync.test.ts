import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { store } from '../../state/store';

// Regression tests for issue #352: the hosted sightline sid must travel with the ray between the
// 3D iframe and the spectra pane in both directions.
// scripts/run-tests.mjs runs the bundled tests with cwd = ui/.
const src = (rel: string) => readFileSync(resolve(process.cwd(), rel), 'utf8');
const method = (code: string, sig: string) =>
  code.match(new RegExp(`\\n  (?:private )?${sig}\\([^)]*\\)[^{]*\\{[\\s\\S]*?\\n  \\}`))?.[0] ?? '';

describe('3D ray sync carries the hosted sid (#352)', () => {
  const viewport = src('src/components/Viewport3D.ts');

  it('posts cgs-sync-ray from one place, with the selected sid', () => {
    assert.equal(viewport.match(/type: 'cgs-sync-ray'/g)?.length, 1);
    const post = method(viewport, 'postSyncRay');
    assert.match(post, /store\.getSelectedSightlineId\(\)/);
    assert.match(method(viewport, 'postSyncRayPayload'), /sid: activeSid/);
  });

  it('in nearest-match mode sends the matched hosted sid (the ray Spectra casts), not the custom geometry', () => {
    const post = method(viewport, 'postSyncRay');
    assert.match(post, /store\.shouldMatchNearestSightline\(\)/);
    assert.match(post, /selectHostedSightlineEntry\(cat, obj, ray, null, true\)/);
    assert.match(post, /seq !== this\.syncRaySeq/);
    assert.doesNotMatch(post, /store\.selectSightline|store\.updateRay/);
  });

  it('nearest-match mode survives a geometry-only update (what the 3D pick echo does)', () => {
    const ray = { impactB: 0.3, azimuthDeg: 40, inclinationDeg: 60 };
    store.updateRay({ ...ray, sid: null });
    assert.equal(store.shouldMatchNearestSightline(), true);
    store.updateRay({ ...ray, azimuthDeg: 41 });
    assert.equal(store.shouldMatchNearestSightline(), true);
    assert.equal(store.getSelectedSightlineId(), null);
  });

  it('uses that payload after an iframe reload as well as on store changes', () => {
    assert.match(method(viewport, 'syncLiveStateAfterReady'), /this\.postSyncRay\(state\)/);
    assert.match(viewport, /changed\.has\('ray'\)[\s\S]{0,200}this\.postSyncRay\(state\)/);
  });
});

describe('a ray picked in 3D selects its sid for the spectra (#352)', () => {
  it('SpectraPane reads rayId from cgs-ray-selected', () => {
    const handler = method(src('src/components/SpectraPane.ts'), 'handleWindowMessage');
    assert.match(handler, /cgs-ray-selected/);
    assert.match(handler, /msg\.rayId/);
    assert.match(handler, /store\.selectSightline\(rawSid/);
  });

  it('the geometry-only update from Viewport3D keeps the selected sid', () => {
    const sid = 'rand_b031_a334_s175141482';
    const ray = { impactB: 0.12, azimuthDeg: 334.1, inclinationDeg: 64 };
    store.selectSightline(sid, ray);
    store.updateRay(ray); // Viewport3D's cgs-ray-selected handler, which runs alongside SpectraPane's
    assert.equal(store.getSelectedSightlineId(), sid);
    store.updateRay({ ...ray, rayId: 'custom-ray' });
    assert.equal(store.getSelectedSightlineId(), null);
  });

  it('SpectraPane.handleWindowMessage validates ev.origin/ev.source and Viewport3D preserves rayId/sid (Finding 7)', () => {
    const spectraHandler = method(src('src/components/SpectraPane.ts'), 'handleWindowMessage');
    assert.match(spectraHandler, /isTrustedViewportRayMessage/);
    const guardSrc = src('src/lib/mainLifecycleGuards.ts');
    assert.match(guardSrc, /ev\.origin/);
    assert.match(guardSrc, /ev\.source/);

    const viewportSrc = src('src/components/Viewport3D.ts');
    const vpHandler = method(viewportSrc, 'handleMessage');
    assert.match(vpHandler, /isTrustedIframeMessage/);
    assert.match(vpHandler, /rawSid/);

    const u3d = readFileSync(resolve(process.cwd(), '../portals/unified3d/index.html'), 'utf8');
    const selectMethod = u3d.match(/\n  select\(id, opts = \{\}\) \{[\s\S]*?\n  \}/)?.[0] ?? '';
    assert.match(selectMethod, /p0:\s*e\.p0/);
    assert.match(selectMethod, /p1:\s*e\.p1/);
    assert.match(selectMethod, /b_kpc:\s*e\.b_kpc/);
  });

  it('SpectraPane rejects cross-origin or spoofed-source cgs-ray-selected messages at runtime', async () => {
    const { isTrustedViewportRayMessage } = await import('../../lib/mainLifecycleGuards');
    const { SpectraPane } = await import('../SpectraPane');
    const trustedIframeWin = { marker: 'trusted-iframe' } as unknown as Window;
    const hostWin = {
      location: { origin: 'http://127.0.0.1:8790' },
      MessageEvent: class FakeMessageEvent {},
    } as unknown as Window;
    const fakeDoc = {
      querySelector: () => ({
        getAttribute: () => '/portals/unified3d/index.html',
        src: 'http://127.0.0.1:8790/portals/unified3d/index.html',
        contentWindow: trustedIframeWin,
      }),
    } as unknown as Document;

    // 1. Guard helper rejects untrusted origin, wrong source, and self-source
    assert.equal(
      isTrustedViewportRayMessage(
        { origin: 'https://evil.example', source: trustedIframeWin, data: {} } as unknown as MessageEvent,
        { windowRef: hostWin, documentRef: fakeDoc },
      ),
      false,
    );
    assert.equal(
      isTrustedViewportRayMessage(
        { origin: 'http://127.0.0.1:8790', source: hostWin, data: {} } as unknown as MessageEvent,
        { windowRef: hostWin, documentRef: fakeDoc },
      ),
      false,
    );
    assert.equal(
      isTrustedViewportRayMessage(
        { origin: 'http://127.0.0.1:8790', source: trustedIframeWin, data: {} } as unknown as MessageEvent,
        { windowRef: hostWin, documentRef: fakeDoc },
      ),
      true,
    );

    // 2. SpectraPane.handleWindowMessage enforces isTrustedViewportMessage callback at runtime
    const fakePane = {
      isTrustedViewportMessage: (ev: MessageEvent) =>
        ev.origin === 'http://127.0.0.1:8790' && ev.source === trustedIframeWin,
    };
    const handle = (SpectraPane.prototype as unknown as { handleWindowMessage(ev: MessageEvent): void })
      .handleWindowMessage;

    store.selectSightline('initial_sid', { impactB: 0.25, azimuthDeg: 10, inclinationDeg: 60 });

    handle.call(fakePane, {
      origin: 'https://evil.example',
      source: trustedIframeWin,
      data: { type: 'cgs-ray-selected', rayId: 'spoofed_sid', impactB: 0.9, azimuthDeg: 99, inclinationDeg: 15 },
    } as unknown as MessageEvent);
    assert.equal(store.getSelectedSightlineId(), 'initial_sid');

    handle.call(fakePane, {
      origin: 'http://127.0.0.1:8790',
      source: null,
      data: { type: 'cgs-ray-selected', rayId: 'spoofed_sid', impactB: 0.9, azimuthDeg: 99, inclinationDeg: 15 },
    } as unknown as MessageEvent);
    assert.equal(store.getSelectedSightlineId(), 'initial_sid');

    handle.call(fakePane, {
      origin: 'http://127.0.0.1:8790',
      source: trustedIframeWin,
      data: { type: 'cgs-ray-selected', rayId: 'trusted_sid', impactB: 0.42, azimuthDeg: 120, inclinationDeg: 45 },
    } as unknown as MessageEvent);
    assert.equal(store.getSelectedSightlineId(), 'trusted_sid');
    assert.ok(Math.abs(store.get().ray.impactB - 0.42) < 1e-6);
  });
});
