import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildMainWindowUrl,
  buildToolkitUrl,
  buildWorkspaceUrl,
  hasExplicitWorkspaceInSearch,
  isPopoutSearch,
  isSplitViewActive,
  normalizeWorkspaceId,
  parsePopoutWindowFromSearch,
  parseToolkitFromSearch,
  parseWorkspaceFromSearch,
  resolveEffectiveSplitLayout,
  resolvePopoutWindowRoute,
  sanitizeNativeSnapshot,
  sanitizeSyncPayload,
  sanitizeSyncText,
  syncToolkitToUrl,
  syncWorkspaceToUrl,
  WORKSPACES,
  WorkspaceRouter,
  type BroadcastChannelLike,
  type WorkspaceId,
  type WorkspaceSyncPayload,
} from '../workspaceRouter';

class FakeChannel implements BroadcastChannelLike {
  onmessage: ((event: { data: unknown }) => void) | null = null;
  readonly sent: unknown[] = [];
  closed = false;

  postMessage(message: unknown): void {
    this.sent.push(message);
  }

  close(): void {
    this.closed = true;
  }

  receive(data: unknown): void {
    this.onmessage?.({ data });
  }
}

describe('state/workspaceRouter hardening', () => {
  it('preserves all workspace tabs and rejects Object.prototype / pollution keys', () => {
    assert.deepEqual(
      WORKSPACES.map((w) => w.id),
      ['cgm', 'fits', 'spectra', 'studio'],
    );

    const poisonedKeys = [
      '__proto__',
      'constructor',
      'prototype',
      'CONSTRUCTOR',
      'toString',
      'valueOf',
      'hasOwnProperty',
      'isPrototypeOf',
      '__PROTO__',
      '  __proto__  ',
    ];
    for (const key of poisonedKeys) {
      assert.equal(normalizeWorkspaceId(key), null, `normalizeWorkspaceId(${key})`);
      assert.equal(hasExplicitWorkspaceInSearch(`?workspace=${encodeURIComponent(key)}`), false);
      assert.equal(parseWorkspaceFromSearch(`?workspace=${encodeURIComponent(key)}`), 'cgm');
      assert.equal(parseWorkspaceFromSearch(`?ws=${encodeURIComponent(key)}`), 'cgm');
      assert.equal(parseWorkspaceFromSearch(`?tab=${encodeURIComponent(key)}`), 'cgm');
      assert.equal(parseToolkitFromSearch(`?toolkit=${encodeURIComponent(key)}`), null);
      assert.equal(parsePopoutWindowFromSearch(`?window=${encodeURIComponent(key)}`), null);
      assert.deepEqual(resolvePopoutWindowRoute(key), { kind: 'unknown', windowId: '' });
    }

    // Valid prototype-adjacent or mixed searches still route cleanly
    assert.equal(parseWorkspaceFromSearch('?workspace=2d-maps'), 'fits');
    assert.equal(parseWorkspaceFromSearch('?ws=voigt'), 'spectra');
    assert.equal(parseWorkspaceFromSearch('?tab=labs'), 'studio');
    assert.equal(parseWorkspaceFromSearch('?workspace=3dview'), 'cgm');
  });

  it('handles non-string runtime inputs cleanly without throwing', () => {
    for (const bad of [null, undefined, 123, {}, [], true] as unknown[]) {
      assert.equal(normalizeWorkspaceId(bad as string), null);
      assert.equal(hasExplicitWorkspaceInSearch(bad as string), false);
      assert.equal(parseWorkspaceFromSearch(bad as string), 'cgm');
      assert.equal(isPopoutSearch(bad as string), false);
      assert.equal(parseToolkitFromSearch(bad as string), null);
      assert.equal(parsePopoutWindowFromSearch(bad as string), null);
      assert.deepEqual(resolvePopoutWindowRoute(bad as string), { kind: 'unknown', windowId: '' });
      assert.equal(sanitizeSyncText(bad as string, 32), '');
    }

    assert.equal(sanitizeSyncText('hello', Number.NaN), '');
    assert.equal(sanitizeSyncText('hello', 0), '');
    assert.equal(resolveEffectiveSplitLayout('bogus' as WorkspaceId, 'bogus' as never), '3d');
    assert.equal(resolveEffectiveSplitLayout('constructor' as WorkspaceId, 'split'), 'split');
    assert.equal(resolveEffectiveSplitLayout('spectra', 'bogus' as never), 'spectra');
    assert.equal(isSplitViewActive('constructor' as WorkspaceId, 'split'), false);
    assert.equal(isSplitViewActive('unknown' as WorkspaceId, 'split'), false);
  });

  it('falls back cleanly on invalid routes/tabs without stale active workspace or toolkit state', () => {
    const prevWindow = (globalThis as { window?: unknown }).window;
    const historyCalls: Array<{ method: 'push' | 'replace'; state: unknown; url: string }> = [];
    const openedUrls: string[] = [];
    const locationObj = { href: 'http://127.0.0.1:19160/?workspace=fits&toolkit=cloudy' };

    (globalThis as { window?: unknown }).window = {
      location: locationObj,
      history: {
        state: {},
        replaceState: (state: unknown, _title: string, url: string) => {
          historyCalls.push({ method: 'replace', state, url });
          locationObj.href = url;
        },
        pushState: (state: unknown, _title: string, url: string) => {
          historyCalls.push({ method: 'push', state, url });
          locationObj.href = url;
        },
      },
      open: (url: string) => {
        openedUrls.push(url);
        return { opener: {} };
      },
    };

    try {
      const router = new WorkspaceRouter({
        initialWorkspace: 'constructor' as WorkspaceId,
        initialToolkit: 123 as unknown as string,
        senderId: '   ',
        autoConnect: false,
      });
      assert.equal(router.getActive(), 'cgm');
      assert.equal(router.getActiveToolkit(), null);
      assert.ok(router.getSenderId().startsWith('cgs-tab-'));

      const wsEvents: WorkspaceId[] = [];
      const tkEvents: Array<string | null> = [];
      router.subscribe((ws) => wsEvents.push(ws));
      router.subscribeToolkit((tk) => tkEvents.push(tk));

      // Move to valid non-default state, then set invalid/poisoned values -> must fall back, never stay stale
      router.setActive('fits', { pushState: true });
      assert.equal(router.getActive(), 'fits');
      router.setActive('__proto__' as WorkspaceId, { pushState: true });
      assert.equal(router.getActive(), 'cgm');
      assert.deepEqual(wsEvents, ['fits', 'cgm']);
      assert.equal(new URL(locationObj.href).searchParams.get('workspace'), 'cgm');
      assert.deepEqual(historyCalls[historyCalls.length - 1].state, { cgsWorkspace: 'cgm' });

      router.setActiveToolkit('cloudy', { pushState: true });
      assert.equal(router.getActiveToolkit(), 'cloudy');
      router.setActiveToolkit('toString', { pushState: true });
      assert.equal(router.getActiveToolkit(), null);
      assert.deepEqual(tkEvents, ['cloudy', null]);
      assert.equal(new URL(locationObj.href).searchParams.get('toolkit'), null);
      assert.deepEqual(historyCalls[historyCalls.length - 1].state, { cgsToolkit: null });

      // syncWorkspaceToUrl / syncToolkitToUrl normalize invalid inputs and preserve workspace when clearing toolkit
      syncWorkspaceToUrl('unknown-tab' as WorkspaceId, { pushState: true });
      assert.equal(new URL(locationObj.href).searchParams.get('workspace'), 'cgm');
      assert.deepEqual(historyCalls[historyCalls.length - 1].state, { cgsWorkspace: 'cgm' });

      locationObj.href = 'http://127.0.0.1:19160/?workspace=spectra&toolkit=cloudy&tk=radex';
      syncToolkitToUrl('__proto__', { pushState: true });
      assert.equal(new URL(locationObj.href).searchParams.get('workspace'), 'spectra');
      assert.equal(new URL(locationObj.href).searchParams.get('toolkit'), null);
      assert.equal(new URL(locationObj.href).searchParams.get('tk'), null);
      assert.deepEqual(historyCalls[historyCalls.length - 1].state, { cgsToolkit: null });

      // popOut falls back to cgm on invalid workspace; popOutToolkit refuses invalid/forbidden toolkit ids
      const badWsPop = router.popOut('constructor' as WorkspaceId);
      assert.equal(badWsPop.opened, true);
      assert.equal(new URL(badWsPop.url).searchParams.get('workspace'), 'cgm');

      const opensBefore = openedUrls.length;
      assert.equal(router.popOutToolkit('__proto__').opened, false);
      assert.equal(router.popOutToolkit('nonexistent-toolkit').opened, false);
      assert.equal(router.popOutToolkit(null as unknown as string).opened, false);
      assert.equal(openedUrls.length, opensBefore);
    } finally {
      if (prevWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = prevWindow;
      }
    }
  });

  it('sanitizes URL builders across non-string baseHref, invalid toolkit ids, and relative URLs with ? or #', () => {
    const wsFromInvalid = buildWorkspaceUrl('__proto__' as WorkspaceId, null as unknown as string);
    assert.equal(wsFromInvalid, 'http://localhost/?workspace=cgm');

    const mainFromInvalid = buildMainWindowUrl(undefined as unknown as string);
    assert.equal(mainFromInvalid, 'http://localhost/');

    const tkPoisoned = buildToolkitUrl(
      '__proto__',
      'http://127.0.0.1:19160/?toolkit=cloudy&tk=radex&workspace=fits&live_token=s&code=c&theme=dark#h',
    );
    const parsedPoison = new URL(tkPoisoned);
    assert.equal(parsedPoison.searchParams.get('toolkit'), null);
    assert.equal(parsedPoison.searchParams.get('tk'), null);
    assert.equal(parsedPoison.searchParams.get('workspace'), null);
    assert.equal(parsedPoison.searchParams.get('live_token'), null);
    assert.equal(parsedPoison.searchParams.get('code'), null);
    assert.equal(parsedPoison.searchParams.get('theme'), 'dark');
    assert.equal(parsedPoison.hash, '#h');

    // Relative URL containing extra ? in query value and # in hash fragment
    const rel = buildWorkspaceUrl('studio', '/app?redirect=/x?y=1&tab=old#a#b');
    assert.equal(rel, '/app?redirect=%2Fx%3Fy%3D1&workspace=studio#a#b');
  });

  it('hardens sanitizeSyncPayload and sanitizeNativeSnapshot against arrays, coerced numbers, and pollution', () => {
    assert.equal(sanitizeSyncPayload([]), null);
    assert.equal(sanitizeSyncPayload(null), null);
    assert.equal(sanitizeNativeSnapshot([]), undefined);

    // Null/empty/boolean coordinates must not coerce to 0
    assert.equal(
      sanitizeSyncPayload({
        ray: { impactB: null, azimuthDeg: '', inclinationDeg: false },
      }),
      null,
    );
    assert.equal(
      sanitizeNativeSnapshot({
        id: 'obj-1',
        name: 'Halo 1',
        scale: 'CGM',
        redshift: null,
        boxSize: '',
        cells: false,
      }),
      undefined,
    );

    // Hostile pollution keys ignored; forbidden ids/workspaces/toolkits dropped; Object.prototype untouched
    const hostilePayload = JSON.parse(
      '{"__proto__":{"pollutedSync":true},"constructor":{"prototype":{"pollutedSync2":true}},"objectId":"__proto__","workspace":"constructor","toolkit":"prototype","theme":"light","ray":{"impactB":0.25,"azimuthDeg":-0,"inclinationDeg":45},"nativeSnapshot":{"id":"halo_1","rawId":"__proto__","name":"Halo\\u00001","scale":"CGM","redshift":-0,"boxSize":200,"cells":64,"unit":"kpc","__proto__":{"pollutedSnap":true}}}',
    );
    const clean = sanitizeSyncPayload(hostilePayload);
    const probe = {} as Record<string, unknown>;
    assert.equal(probe.pollutedSync, undefined);
    assert.equal(probe.pollutedSync2, undefined);
    assert.equal(probe.pollutedSnap, undefined);
    assert.ok(clean);
    assert.equal(clean.objectId, undefined);
    assert.equal(clean.workspace, undefined);
    assert.equal(clean.toolkit, undefined);
    assert.equal(clean.theme, 'light');
    assert.equal(Object.is(clean.ray?.azimuthDeg, 0), true);
    assert.equal(clean.nativeSnapshot?.id, 'halo_1');
    assert.equal(clean.nativeSnapshot?.rawId, undefined);
    assert.equal(clean.nativeSnapshot?.name, 'Halo1');
    assert.equal(Object.is(clean.nativeSnapshot?.redshift, 0), true);
    assert.equal(Object.prototype.hasOwnProperty.call(clean, '__proto__'), false);

    // Inherited properties must not leak through
    const inherited = Object.create({ theme: 'light', scale: 'ICM' });
    assert.equal(sanitizeSyncPayload(inherited), null);

    // Forbidden nativeSnapshot.id rejected
    assert.equal(
      sanitizeNativeSnapshot({
        id: 'constructor',
        name: 'Bad',
        scale: 'CGM',
        redshift: 0,
        boxSize: 100,
        cells: 32,
      }),
      undefined,
    );
  });

  it('ignores malformed BroadcastChannel messages, suppresses external remote sync echoes, and isolates subscribers', () => {
    const ch = new FakeChannel();
    const router = new WorkspaceRouter({
      initialWorkspace: 'cgm',
      senderId: 'self-tab',
      group: 'own',
      channelFactory: () => ch,
    });

    const peerCounts: number[] = [];
    const payloads: WorkspaceSyncPayload[] = [];
    router.onPeerCountChange((count) => peerCounts.push(count));
    router.onRemoteSync((payload) => payloads.push(payload));

    // Malformed messages must not register peers or trigger callbacks
    ch.receive(null);
    ch.receive([]);
    ch.receive({ senderId: '__proto__', kind: 'hello' });
    ch.receive({ senderId: 'bad\x00id', kind: 'hello' });
    ch.receive({ senderId: 'peer-1', kind: 'unknown-kind' });
    ch.receive({ senderId: 'self-tab', kind: 'state-sync', payload: { theme: 'light' } });
    assert.equal(router.getPeerCount(), 0);
    assert.deepEqual(peerCounts, []);
    assert.deepEqual(payloads, []);

    // Valid state-sync works and updates peer count once
    ch.receive({ senderId: 'peer-1', group: 'own', kind: 'state-sync', payload: { workspace: 'fits' } });
    assert.equal(router.getPeerCount(), 1);
    assert.deepEqual(peerCounts, [1]);
    assert.deepEqual(payloads, [{ workspace: 'fits' }]);

    // External remote sync suppression stops broadcastState echo loops
    let sentDuringSuppression: boolean | null = null;
    router.runWithRemoteSyncSuppression(() => {
      assert.equal(router.isApplyingRemoteSync(), true);
      sentDuringSuppression = router.broadcastState({ theme: 'light' });
    });
    assert.equal(sentDuringSuppression, false);
    assert.equal(router.isApplyingRemoteSync(), false);
    assert.doesNotThrow(() => router.runWithRemoteSyncSuppression(null as unknown as () => void));

    // Non-function subscriber returns safe no-op unsubscribe
    const noopUnsub = router.subscribe(null as unknown as (ws: WorkspaceId) => void);
    assert.doesNotThrow(() => noopUnsub());

    // Throwing listener and mid-notify subscription stay isolated
    let lateCalls = 0;
    const seen: WorkspaceId[] = [];
    router.subscribe(() => {
      router.subscribe(() => {
        lateCalls += 1;
      });
      throw new Error('subscriber boom');
    });
    router.subscribe((ws) => seen.push(ws));
    router.setActive('studio', { updateUrl: false });
    assert.deepEqual(seen, ['studio']);
    assert.equal(lateCalls, 0);

    router.disconnectChannel();
  });
});
