import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import {
  fetchBackendsStatus,
  getCachedBackendsStatus,
  isBackendsStatusReachable,
  matchPackagesForToolkit,
  normalizeBackendToolkitKey,
  resetBackendsStatusCacheForTests,
  resolveToolkitBackendProvenance,
  setCachedBackendsStatus,
  subscribeBackendsStatus,
} from '../backendProvenance';
import { settingsStore, type BackendExecutionMode } from '../../state/settings';
import type {
  BackendPackageStatusItem,
  BackendsStatusPayload,
} from '../../components/SettingsModal';

function makePkg(overrides?: Partial<BackendPackageStatusItem>): BackendPackageStatusItem {
  return {
    id: 'pyneb',
    toolkit_id: 'pyneb',
    name: 'PyNeb',
    category: 'CGM & Spectroscopy',
    kind: 'python',
    import_name: 'pyneb',
    pip_package: 'PyNeb',
    installed: true,
    version: '1.1.19',
    mode: 'auto',
    install_cmd: 'pip install PyNeb',
    ...overrides,
  };
}

function makePayload(overrides?: Partial<BackendsStatusPayload>): BackendsStatusPayload {
  return {
    ok: true,
    python_version: '3.12.0',
    python_executable: '/usr/bin/python3',
    env_type: 'venv',
    total_packages: 1,
    installed_packages: 1,
    modes: {},
    packages: [makePkg()],
    ...overrides,
  };
}

describe('backendProvenance hardening', () => {
  beforeEach(() => {
    resetBackendsStatusCacheForTests();
    settingsStore.reset();
  });

  afterEach(() => {
    resetBackendsStatusCacheForTests();
    settingsStore.reset();
  });

  it('guards normalizeBackendToolkitKey against non-strings and prototype keys', () => {
    assert.equal(normalizeBackendToolkitKey(null as unknown as string), '');
    assert.equal(normalizeBackendToolkitKey(undefined as unknown as string), '');
    assert.equal(normalizeBackendToolkitKey(123 as unknown as string), '');
    assert.equal(normalizeBackendToolkitKey('   '), '');
    for (const protoKey of ['constructor', 'toString', 'hasOwnProperty', 'valueOf', '__proto__', 'prototype']) {
      const normalized = normalizeBackendToolkitKey(protoKey);
      assert.equal(typeof normalized, 'string');
      assert.equal(normalized, protoKey.toLowerCase());
    }
  });

  it('guards matchPackagesForToolkit against missing, null, or malformed entries', () => {
    assert.deepEqual(matchPackagesForToolkit(null as unknown as string, [makePkg()]), []);
    assert.deepEqual(matchPackagesForToolkit('pyneb', null as unknown as BackendPackageStatusItem[]), []);
    const dirtyPackages = [
      null,
      undefined,
      'pyneb',
      [],
      { toolkit_id: 'pyneb', installed: true },
      { id: '   ', toolkit_id: 'pyneb', installed: true },
      makePkg({ id: 'pyneb', toolkit_id: undefined as unknown as string }),
    ] as unknown as BackendPackageStatusItem[];
    assert.deepEqual(
      matchPackagesForToolkit('pyneb', dirtyPackages).map((p) => p.id),
      ['pyneb'],
    );
  });

  it('ignores inherited prototype mode overrides and handles null localModes safely', () => {
    const payload = makePayload();
    const inheritedLocal = Object.create({ pyneb: 'preview' }) as Record<string, BackendExecutionMode>;
    const inheritedServer = Object.create({ pyneb: 'preview' }) as Record<string, BackendExecutionMode>;
    const res = resolveToolkitBackendProvenance(
      'pyneb',
      makePayload({ modes: inheritedServer }),
      inheritedLocal,
    );
    assert.equal(res.kind, 'native');
    assert.equal(res.mode, 'auto');

    // Explicitly passing null localModes should not throw
    const withNullModes = resolveToolkitBackendProvenance(
      'pyneb',
      payload,
      null as unknown as Record<string, BackendExecutionMode>,
    );
    assert.equal(withNullModes.kind, 'native');

    // Prototype key toolkit lookup never reads Object.prototype
    const protoRes = resolveToolkitBackendProvenance('constructor', payload, {});
    assert.equal(protoRes.kind, 'preview');
    assert.equal(protoRes.mode, 'auto');
  });

  it('treats malformed or failed-probe payloads honestly without falsely claiming upstream or missing', () => {
    for (const badPayload of [
      undefined,
      {},
      [],
      { ok: true, packages: 'not-an-array' },
    ] as unknown as BackendsStatusPayload[]) {
      const res = resolveToolkitBackendProvenance('pyneb', badPayload, {});
      assert.equal(res.kind, 'preview');
      assert.equal(res.probed, false);
      assert.equal(res.installed, false);
      assert.ok(res.tooltip.includes('while probing'));
    }

    const failedProbe = resolveToolkitBackendProvenance(
      'pyneb',
      makePayload({ ok: false, packages: [] }),
      {},
    );
    assert.equal(failedProbe.kind, 'preview');
    assert.equal(failedProbe.probed, false);
    assert.ok(failedProbe.tooltip.includes('probe failed'));
    assert.ok(!failedProbe.tooltip.includes('not installed'));

    const partialFailedProbe = resolveToolkitBackendProvenance(
      'pyneb',
      makePayload({ ok: false, packages: [makePkg({ installed: false })] }),
      {},
    );
    assert.equal(partialFailedProbe.kind, 'preview');
    assert.equal(partialFailedProbe.probed, false);
    assert.ok(partialFailedProbe.tooltip.includes('probe failed'));
    assert.ok(!partialFailedProbe.tooltip.includes('not installed'));

    // Inherited prototype properties on pkg items must not pass as own properties
    const inheritedPkg = Object.assign(Object.create({ installed: true, upstream_exec: true, version: '9.9.9' }), {
      id: 'pyneb',
      toolkit_id: 'pyneb',
    }) as BackendPackageStatusItem;
    const inheritedRes = resolveToolkitBackendProvenance(
      'pyneb',
      makePayload({ packages: [inheritedPkg] }),
      {},
    );
    assert.equal(inheritedRes.kind, 'preview');
    assert.equal(inheritedRes.installed, false);
    assert.equal(inheritedRes.version, null);

    // Non-string toolkitId fails closed to empty string
    const badToolkit = resolveToolkitBackendProvenance(null as unknown as string, makePayload(), {});
    assert.equal(badToolkit.toolkitId, '');
    assert.equal(badToolkit.kind, 'preview');
  });

  it('requires strict boolean installed and fails closed on non-boolean upstream_exec', () => {
    const stringFalse = resolveToolkitBackendProvenance(
      'pyneb',
      makePayload({ packages: [makePkg({ installed: 'false' as unknown as boolean })] }),
      {},
    );
    assert.equal(stringFalse.kind, 'preview');
    assert.equal(stringFalse.installed, false);

    const numericOne = resolveToolkitBackendProvenance(
      'pyneb',
      makePayload({ packages: [makePkg({ installed: 1 as unknown as boolean })] }),
      {},
    );
    assert.equal(numericOne.kind, 'preview');
    assert.equal(numericOne.installed, false);

    const nonBoolExec = resolveToolkitBackendProvenance(
      'pyneb',
      makePayload({ packages: [makePkg({ upstream_exec: 'false' as unknown as boolean })] }),
      {},
    );
    assert.equal(nonBoolExec.kind, 'preview');
    assert.equal(nonBoolExec.installed, true);
    assert.ok(nonBoolExec.tooltip.includes('still runs the built-in engine'));

    const nullExec = resolveToolkitBackendProvenance(
      'pyneb',
      makePayload({ packages: [makePkg({ upstream_exec: null as unknown as boolean })] }),
      {},
    );
    assert.equal(nullExec.kind, 'native');
  });

  it('sanitizes backend version strings and drops placeholder or non-string versions', () => {
    const sanitized = resolveToolkitBackendProvenance(
      'pyneb',
      makePayload({ packages: [makePkg({ version: '1.2.3\r\n<script>alert(1)</script>' })] }),
      {},
    );
    assert.equal(sanitized.kind, 'native');
    assert.ok(sanitized.version !== null && !/[<>\r\n]/.test(sanitized.version));
    assert.ok(!/<script/i.test(sanitized.tooltip) && !/[\r\n]/.test(sanitized.tooltip));
    assert.ok(sanitized.tooltip.includes('Settings > Scientific Backends'));

    const placeholder = resolveToolkitBackendProvenance(
      'pyneb',
      makePayload({ packages: [makePkg({ version: '  Installed  ' })] }),
      {},
    );
    assert.equal(placeholder.version, null);

    const nonString = resolveToolkitBackendProvenance(
      'pyneb',
      makePayload({ packages: [makePkg({ version: 123 as unknown as string })] }),
      {},
    );
    assert.equal(nonString.version, null);
  });

  it('sanitizes cached payloads and prevents stale in-flight fetches from overwriting explicit updates', async () => {
    const dirtyModes = JSON.parse('{"__proto__":{"pyneb":"preview"},"pyneb":"upstream","bad":"nope"}');
    setCachedBackendsStatus(
      makePayload({
        modes: dirtyModes,
        packages: [null as unknown as BackendPackageStatusItem, makePkg()],
      }),
    );
    const cached = getCachedBackendsStatus();
    assert.ok(cached);
    assert.equal(Object.hasOwn(cached.modes ?? {}, '__proto__'), false);
    assert.equal(Object.hasOwn(cached.modes ?? {}, 'bad'), false);
    assert.equal(cached.modes?.pyneb, 'upstream');
    assert.equal(cached.packages.length, 1);

    // Non-object cached payload clears cache cleanly
    setCachedBackendsStatus('corrupt' as unknown as BackendsStatusPayload);
    assert.equal(getCachedBackendsStatus(), null);

    // Malformed fetch response marks unreachable and keeps previous cache
    setCachedBackendsStatus(makePayload({ installed_packages: 7 }));
    const badFetch = (async () => ({ ok: true, json: async () => ({ nope: true }) })) as unknown as typeof fetch;
    const afterBad = await fetchBackendsStatus({ force: true, fetcher: badFetch, apiBase: 'http://test.local' });
    assert.equal(isBackendsStatusReachable(), false);
    assert.equal(afterBad?.installed_packages, 7);

    // Stale in-flight fetch must not clobber a newer explicit setCachedBackendsStatus
    let resolveSlow!: (resp: Response) => void;
    const slowFetch = (() =>
      new Promise<Response>((resolve) => {
        resolveSlow = resolve;
      })) as unknown as typeof fetch;
    const inflight = fetchBackendsStatus({ force: true, fetcher: slowFetch, apiBase: 'http://test.local' });
    setCachedBackendsStatus(makePayload({ installed_packages: 9 }));
    resolveSlow({
      ok: true,
      json: async () => makePayload({ installed_packages: 2 }),
    } as Response);
    const result = await inflight;
    assert.equal(result?.installed_packages, 9);
    assert.equal(getCachedBackendsStatus()?.installed_packages, 9);
  });

  it('prevents stale in-flight failures, rejections, and malformed JSON from clobbering lastProbeReachable', async () => {
    // 1) Stale !resp.ok after resetBackendsStatusCacheForTests() must leave reachable === null
    let resolveStaleNotOk!: (resp: Response) => void;
    const staleNotOkFetch = (() =>
      new Promise<Response>((resolve) => {
        resolveStaleNotOk = resolve;
      })) as unknown as typeof fetch;
    const pendingNotOk = fetchBackendsStatus({
      force: true,
      fetcher: staleNotOkFetch,
      apiBase: 'http://test.local',
    });
    resetBackendsStatusCacheForTests();
    let notifications = 0;
    const unsub1 = subscribeBackendsStatus(() => {
      notifications += 1;
    });
    resolveStaleNotOk({ ok: false, status: 503 } as Response);
    await pendingNotOk;
    assert.equal(isBackendsStatusReachable(), null);
    assert.equal(notifications, 0);
    unsub1();

    // 2) Stale rejection after a newer fetch succeeded must leave reachable === true
    let rejectStale!: (err: Error) => void;
    const staleRejectFetch = (() =>
      new Promise<Response>((_resolve, reject) => {
        rejectStale = reject;
      })) as unknown as typeof fetch;
    const pendingReject = fetchBackendsStatus({
      force: true,
      fetcher: staleRejectFetch,
      apiBase: 'http://test.local',
    });
    const freshOkFetch = (async () => ({
      ok: true,
      json: async () => makePayload({ installed_packages: 11 }),
    })) as unknown as typeof fetch;
    await fetchBackendsStatus({ force: true, fetcher: freshOkFetch, apiBase: 'http://test.local' });
    assert.equal(isBackendsStatusReachable(), true);

    let notificationsAfterOk = 0;
    const unsub2 = subscribeBackendsStatus(() => {
      notificationsAfterOk += 1;
    });
    rejectStale(new Error('stale network failure'));
    const staleRes = await pendingReject;
    assert.equal(isBackendsStatusReachable(), true);
    assert.equal(staleRes?.installed_packages, 11);
    assert.equal(notificationsAfterOk, 0);
    unsub2();

    // 3) Stale malformed JSON after setCachedBackendsStatus() must not mark unreachable
    let resolveStaleBadJson!: (resp: Response) => void;
    const staleBadJsonFetch = (() =>
      new Promise<Response>((resolve) => {
        resolveStaleBadJson = resolve;
      })) as unknown as typeof fetch;
    const pendingBadJson = fetchBackendsStatus({
      force: true,
      fetcher: staleBadJsonFetch,
      apiBase: 'http://test.local',
    });
    setCachedBackendsStatus(makePayload({ installed_packages: 12 }));
    let notificationsAfterSet = 0;
    const unsub3 = subscribeBackendsStatus(() => {
      notificationsAfterSet += 1;
    });
    resolveStaleBadJson({ ok: true, json: async () => ({ invalid: true }) } as unknown as Response);
    const badJsonRes = await pendingBadJson;
    assert.equal(isBackendsStatusReachable(), true);
    assert.equal(badJsonRes?.installed_packages, 12);
    assert.equal(notificationsAfterSet, 0);
    unsub3();
  });
});
