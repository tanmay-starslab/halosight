import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  clearClientDatasetCache,
  fetchHostedCatalog,
  fetchLocalPackfileVolumeCube,
  fetchPackfileStatusCached,
  fetchVolumeCube,
  getClientCacheBytes,
  toServerAssetUrl,
} from '../api/coreClient';
import { CATALOG_OBJECTS } from '../data/catalog';
import {
  OFFLINE_PACK_CLI_COMMAND,
  OFFLINE_PACK_TIERS,
  OFFLINE_PREFER_LOCAL_PACKS_KEY,
  buildOfflinePacksStatusSummary,
  clearBrowserDatasetMetadataCache,
  formatByteCount,
  getPreferLocalOfflinePacks,
  probeOfflinePacksStatus,
  renderOfflinePackTiersHtml,
  setPreferLocalOfflinePacks,
} from '../lib/offlineDataPacks';

class MemoryStorage implements Storage {
  private map = new Map<string, string>();

  get length(): number {
    return this.map.size;
  }

  clear(): void {
    this.map.clear();
  }

  getItem(key: string): string | null {
    return this.map.has(key) ? this.map.get(key)! : null;
  }

  key(index: number): string | null {
    return Array.from(this.map.keys())[index] ?? null;
  }

  removeItem(key: string): void {
    this.map.delete(key);
  }

  setItem(key: string, value: string): void {
    this.map.set(key, String(value));
  }
}

describe('Wave 84E: Offline Data Packs localStorage persistence', () => {
  it('defaults cgs.offline.preferLocalPacks to true when unset or unrecognized', () => {
    const storage = new MemoryStorage();
    assert.equal(OFFLINE_PREFER_LOCAL_PACKS_KEY, 'cgs.offline.preferLocalPacks');
    assert.equal(getPreferLocalOfflinePacks(storage), true);

    storage.setItem(OFFLINE_PREFER_LOCAL_PACKS_KEY, 'unexpected-value');
    assert.equal(getPreferLocalOfflinePacks(storage), true);
  });

  it('persists false and true toggles cleanly in localStorage', () => {
    const storage = new MemoryStorage();

    assert.equal(setPreferLocalOfflinePacks(false, storage), false);
    assert.equal(storage.getItem(OFFLINE_PREFER_LOCAL_PACKS_KEY), 'false');
    assert.equal(getPreferLocalOfflinePacks(storage), false);

    assert.equal(setPreferLocalOfflinePacks(true, storage), true);
    assert.equal(storage.getItem(OFFLINE_PREFER_LOCAL_PACKS_KEY), 'true');
    assert.equal(getPreferLocalOfflinePacks(storage), true);
  });

  it('handles null or throwing storage gracefully without crashing', () => {
    assert.equal(getPreferLocalOfflinePacks(null), true);
    const brokenStorage = {
      getItem() {
        throw new Error('SecurityError');
      },
      setItem() {
        throw new Error('QuotaExceededError');
      },
    };
    assert.equal(getPreferLocalOfflinePacks(brokenStorage), true);
    assert.equal(setPreferLocalOfflinePacks(false, brokenStorage), false);
  });

  it('clears browser dataset metadata cache keys while preserving user settings and offline toggle', () => {
    const storage = new MemoryStorage();
    storage.setItem(OFFLINE_PREFER_LOCAL_PACKS_KEY, 'false');
    storage.setItem('cgs.settings.v1', '{"theme":"dark"}');
    storage.setItem('cgs.dataset.tng50_meta', '{"cached":true}');
    storage.setItem('cgs.catalog.cgm_index', '[1,2,3]');
    storage.setItem('cgs.pack.preview64', '{"ok":true}');
    storage.setItem('cgs.hf.etag_map', '{"a":"1"}');

    const res = clearBrowserDatasetMetadataCache(storage);
    assert.equal(res.storageKeysRemoved, 4);
    assert.equal(storage.getItem('cgs.dataset.tng50_meta'), null);
    assert.equal(storage.getItem('cgs.catalog.cgm_index'), null);
    assert.equal(storage.getItem('cgs.pack.preview64'), null);
    assert.equal(storage.getItem('cgs.hf.etag_map'), null);
    assert.equal(storage.getItem(OFFLINE_PREFER_LOCAL_PACKS_KEY), 'false');
    assert.equal(storage.getItem('cgs.settings.v1'), '{"theme":"dark"}');
  });
});

describe('Wave 84E: Offline Data Packs status probing and graceful degradation', () => {
  it('probes Wave 86B /api/packfile/status first and surfaces live packfile metrics', async () => {
    const requestedPaths: string[] = [];
    const mockFetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      requestedPaths.push(url);
      if (url.endsWith('/api/packfile/status')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            pack_dir: '/data/cgs-packs',
            packs: ['preview64.cgs-pack', 'tng50_256.cgs-pack'],
            total_entries: 42,
            total_bytes: 16 * 1024 * 1024,
            offline_ready: true,
          }),
        } as unknown as Response;
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          cache_files: 4,
          cache_mb: 0,
          engine_mode: 'rust-engine',
        }),
      } as unknown as Response;
    }) as typeof fetch;

    const status = await probeOfflinePacksStatus('http://127.0.0.1:8790', mockFetch);
    assert.equal(status.serverReachable, true);
    assert.equal(status.localPackCount, 2);
    assert.equal(status.totalEntries, 42);
    assert.equal(status.cacheMb, 16);
    assert.equal(status.previewPackReady, true);
    assert.equal(status.cacheDir, '/data/cgs-packs');
    assert.equal(
      requestedPaths.some((p) => p.endsWith('/api/offline-packs/status')),
      false,
      'Should not fall back to /api/offline-packs/status when /api/packfile/status succeeds',
    );
    assert.match(renderOfflinePackTiersHtml(status), /Ready Offline/);
  });

  it('does not probe nonexistent /api/offline-packs/status when /api/packfile/status returns 404', async () => {
    const requestedPaths: string[] = [];
    const mockFetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      requestedPaths.push(url);
      if (url.endsWith('/api/packfile/status')) {
        return { ok: false, status: 404 } as unknown as Response;
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          cache_files: 12,
          cache_mb: 142.5,
          engine_mode: 'rust-engine',
        }),
      } as unknown as Response;
    }) as typeof fetch;

    const status = await probeOfflinePacksStatus('http://127.0.0.1:8790', mockFetch);
    assert.equal(status.serverReachable, true);
    assert.equal(status.localPackCount, null);
    assert.equal(status.cacheFiles, 12);
    assert.equal(status.cacheMb, 142.5);
    assert.equal(
      requestedPaths.some((p) => p.endsWith('/api/offline-packs/status')),
      false,
      'Must never probe removed /api/offline-packs/status endpoint',
    );
  });

  it('preserves pack total_size_bytes when telemetry cache_mb > 0 and avoids false mmap copy', () => {
    const summary = buildOfflinePacksStatusSummary({
      telemetry: { cache_files: 5, cache_mb: 10.0 },
      packStatus: {
        file_count: 1,
        files: [{ filename: 'tng50_256.cgs-pack', valid: true }],
        total_entries: 12,
        total_size_bytes: 20 * 1024 * 1024,
        offline_ready: true,
      },
      browserOnline: true,
      preferLocalPacks: true,
      browserMemoryCacheBytes: 0,
    });
    assert.equal(summary.packMb, 20);
    assert.equal(summary.cacheMb, 30);
    assert.equal(summary.previewPackReady, false, 'Tier 2 pack alone must not mark Tier 1 preview ready');
    const tiersHtml = renderOfflinePackTiersHtml(summary);
    assert.equal(tiersHtml.toLowerCase().includes('mmap'), false, 'Tier copy must not claim mmap reads');
  });

  it('degrades cleanly and marks previewPackReady unknown when pack endpoints return 404', async () => {
    const mockFetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/api/packfile/status') || url.endsWith('/api/offline-packs/status')) {
        return { ok: false, status: 404 } as unknown as Response;
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ cache_files: 7, cache_mb: 18.4 }),
      } as unknown as Response;
    }) as typeof fetch;

    const status = await probeOfflinePacksStatus('http://127.0.0.1:8790', mockFetch);
    assert.equal(status.serverReachable, true);
    assert.equal(status.localPackCount, null);
    assert.equal(status.previewPackReady, null);
    assert.equal(status.cacheFiles, 7);
    assert.equal(status.cacheMb, 18.4);
    assert.match(status.summaryLine, /7 cached SSD files/);
    assert.match(status.summaryLine, /18\.4 MB local cache/);
    const html = renderOfflinePackTiersHtml(status);
    assert.match(html, /Analytic Ready/);
    assert.equal(html.includes('Ready Offline'), false);
  });

  it('remains offline-ready when server is unreachable or browser is offline', async () => {
    const failingFetch = (async () => {
      throw new Error('ECONNREFUSED');
    }) as unknown as typeof fetch;

    const standalone = await probeOfflinePacksStatus('http://127.0.0.1:8790', failingFetch);
    assert.equal(standalone.serverReachable, false);
    assert.equal(standalone.connectivity, 'offline-standalone');
    assert.equal(standalone.connectivityLabel, 'Standalone Offline Ready');
    assert.match(standalone.summaryLine, /Tier 1 built-in analytic pack active/);

    const offlineBrowser = buildOfflinePacksStatusSummary({
      telemetry: null,
      packStatus: null,
      browserOnline: false,
      preferLocalPacks: true,
      browserMemoryCacheBytes: 2048,
    });
    assert.equal(offlineBrowser.connectivity, 'offline-browser');
    assert.equal(offlineBrowser.connectivityLabel, 'Offline Mode (Local Ready)');
    assert.equal(formatByteCount(offlineBrowser.browserMemoryCacheBytes), '2.0 KB');

    const tiersHtml = renderOfflinePackTiersHtml(offlineBrowser);
    assert.match(tiersHtml, /Paused Offline/);
  });

  it('propagates AbortSignal cancellation without firing fallback fetch and excludes invalid packfiles', async () => {
    const calledUrls: string[] = [];
    const ac = new AbortController();
    const abortingFetch = (async (input: RequestInfo | URL) => {
      calledUrls.push(String(input));
      ac.abort();
      const err = new Error('Aborted');
      err.name = 'AbortError';
      throw err;
    }) as typeof fetch;

    let threwAbort = false;
    try {
      await probeOfflinePacksStatus('http://127.0.0.1:8790', abortingFetch, ac.signal, null);
    } catch (err) {
      threwAbort = Boolean(err && typeof err === 'object' && (err as { name?: unknown }).name === 'AbortError');
    }
    assert.equal(threwAbort, true, 'probeOfflinePacksStatus must propagate AbortError');
    assert.equal(
      calledUrls.some((u) => u.endsWith('/api/offline-packs/status')),
      false,
      'must not issue fallback /api/offline-packs/status fetch after abort',
    );

    const summary = buildOfflinePacksStatusSummary({
      telemetry: null,
      packStatus: {
        files: [
          { filename: 'corrupt.cgs-pack', valid: false },
          { filename: 'good.cgs-pack', valid: true },
        ],
        offline_ready: true,
      },
      browserOnline: true,
      preferLocalPacks: true,
    });
    assert.equal(summary.localPackCount, 1, 'corrupt packfile (valid: false) must not be counted');

    const corruptOnly = buildOfflinePacksStatusSummary({
      telemetry: null,
      packStatus: {
        files: [{ filename: 'corrupt.cgs-pack', valid: false }],
        offline_ready: false,
      },
      browserOnline: true,
      preferLocalPacks: true,
    });
    assert.equal(corruptOnly.localPackCount, 0);
    const html = renderOfflinePackTiersHtml(corruptOnly);
    assert.match(html, /0 packs cached/);
  });
});

describe('Wave 84E: 3-tier overview and Calm Graphite UX invariants', () => {
  it('renders all 3 required offline pack tiers and CLI command cleanly', () => {
    assert.equal(OFFLINE_PACK_TIERS.length, 3);
    const html = renderOfflinePackTiersHtml();
    assert.match(html, /Tier 1: Built-in Analytic \+ 64\^3 Preview Pack \(~15 MB\)/);
    assert.match(html, /Tier 2: Local 256\^3 Packfile Cache \(indexed SSD reads\)/);
    assert.match(html, /Tier 3: On-Demand Archive Streaming/);
    assert.equal(/\stitle=/.test(html), false, 'Tier HTML must not contain raw title=');
    assert.equal(html.includes('\u00b7'), false, 'Tier HTML must not contain middle dots');
    assert.equal(html.includes('\u2022'), false, 'Tier HTML must not contain bullets');
    assert.ok(OFFLINE_PACK_CLI_COMMAND.includes('build_offline_preview_pack.py'));
  });

  it('enforces Calm Graphite UX rules in SettingsModal Offline Data Packs section', () => {
    const modalPath = resolve(process.cwd(), 'src/components/SettingsModal.ts');
    const modalSrc = readFileSync(modalPath, 'utf8');

    const startIdx = modalSrc.indexOf('<!-- Offline Data Packs & Cache (Wave 84E) -->');
    const endIdx = modalSrc.indexOf('<!-- 5. Scientific Backends & Upstream Dependencies -->');
    assert.ok(startIdx > 0 && endIdx > startIdx, 'Offline Data Packs section bounds not found');

    const sectionHtml = modalSrc.slice(startIdx, endIdx);
    assert.match(sectionHtml, /Offline Data Packs &amp; Cache/);
    assert.match(sectionHtml, /data-offline-setting="preferLocalPacks"/);
    assert.match(sectionHtml, /Prefer Local Offline Packs/);
    assert.match(sectionHtml, /Skip remote Hugging Face fetch when local pack exists/);
    assert.match(sectionHtml, /data-action="copy-offline-pack-cli"/);
    assert.match(sectionHtml, /data-action="clear-browser-dataset-cache"/);
    assert.match(sectionHtml, /data-tooltip=/);

    // Calm Graphite invariants: zero raw title=, zero pill-button clutter, zero middle dots/bullets, zero emojis
    assert.equal(/\stitle=/.test(sectionHtml), false, 'Must not use raw title= attributes');
    assert.equal(sectionHtml.includes('mini-pill-btn'), false, 'Must not use pill-button clutter');
    assert.equal(sectionHtml.includes('\u00b7'), false, 'Must not contain middle dots');
    assert.equal(sectionHtml.includes('\u2022'), false, 'Must not contain bullet characters');
    assert.equal(/\p{Extended_Pictographic}/u.test(sectionHtml), false, 'Must not contain emojis');
  });

  it('wires preferLocalPacks into Hugging Face asset URLs and guards cache clears against in-flight loads', async () => {
    const prevStorage = (globalThis as Record<string, unknown>).localStorage;
    const prevFetch = globalThis.fetch;
    const storage = new MemoryStorage();
    (globalThis as Record<string, unknown>).localStorage = storage;

    try {
      const hfUrl = 'https://huggingface.co/datasets/tanmay-starslab/cgm-atlas/resolve/main/catalog.json';
      setPreferLocalOfflinePacks(true, storage);
      assert.match(toServerAssetUrl(hfUrl), /prefer_local=1/);
      setPreferLocalOfflinePacks(false, storage);
      assert.match(toServerAssetUrl(hfUrl), /prefer_local=0/);

      // Generation guard: clearing the cache while a catalog load is in flight must prevent repopulation
      clearClientDatasetCache();
      let releaseFetch!: () => void;
      const gate = new Promise<void>((resolve) => {
        releaseFetch = resolve;
      });
      globalThis.fetch = (async () => {
        await gate;
        return {
          ok: true,
          status: 200,
          headers: new Headers({ 'x-cgs-cache': 'HIT' }),
          json: async () => ({
            entries: [{ id: 'sl-001', b_kpc: 25 }],
          }),
        } as unknown as Response;
      }) as typeof fetch;

      const inflight = fetchHostedCatalog({
        id: 'cgm-test-gen-guard',
        scale: 'CGM',
        baseUrl: 'https://huggingface.co/datasets/tanmay-starslab/cgm-atlas/resolve/main/',
      } as never);

      clearClientDatasetCache();
      releaseFetch();
      const loaded = await inflight;
      assert.ok(loaded && loaded.entries.length === 1);
      assert.equal(
        getClientCacheBytes(),
        0,
        'In-flight load started before clearClientDatasetCache() must not repopulate cache',
      );
    } finally {
      globalThis.fetch = prevFetch;
      if (prevStorage === undefined) {
        delete (globalThis as Record<string, unknown>).localStorage;
      } else {
        (globalThis as Record<string, unknown>).localStorage = prevStorage;
      }
    }
  });

  it('detects volume.cgspack 64^3 preview readiness, handles pack_dir_configured=false, guards packfileStatusCache, and respects preferLocalPacks=false', async () => {
    // 1. volume.cgspack with 64^3 lod=0 entries marks previewPackReady = true
    const volSummary = buildOfflinePacksStatusSummary({
      telemetry: null,
      packStatus: {
        pack_dir_configured: true,
        pack_dir_exists: true,
        files: [
          {
            filename: 'volume.cgspack',
            valid: true,
            entry_count: 1,
            entries: [{ object_id: 'dreams/0892', level: 0, field: 'density', dims: [64, 64, 64], dtype: 'u8' }],
          },
        ],
        total_entries: 1,
        offline_ready: true,
      },
      browserOnline: true,
      preferLocalPacks: true,
    });
    assert.equal(volSummary.previewPackReady, true);

    // 2. pack_dir_configured=false keeps previewPackReady = null (Analytic Ready, not Analytic Only)
    const unconfiguredSummary = buildOfflinePacksStatusSummary({
      telemetry: null,
      packStatus: {
        pack_dir_configured: false,
        pack_dir_exists: false,
        files: [],
        file_count: 0,
        total_entries: 0,
        offline_ready: false,
      },
      browserOnline: true,
      preferLocalPacks: true,
    });
    assert.equal(unconfiguredSummary.previewPackReady, null);

    // 3. fetchPackfileStatusCached generation guard + preferLocalPacks=false skips /api/packfile/entry
    const prevStorage = (globalThis as Record<string, unknown>).localStorage;
    const prevFetch = globalThis.fetch;
    const storage = new MemoryStorage();
    (globalThis as Record<string, unknown>).localStorage = storage;

    try {
      clearClientDatasetCache();
      let releaseStatus!: () => void;
      const statusGate = new Promise<void>((resolve) => {
        releaseStatus = resolve;
      });
      let statusFetchCount = 0;
      const requestedUrls: string[] = [];
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        requestedUrls.push(url);
        if (url.includes('/api/packfile/status')) {
          statusFetchCount += 1;
          await statusGate;
          return {
            ok: true,
            status: 200,
            json: async () => ({ offline_ready: true, files: [] }),
          } as unknown as Response;
        }
        return { ok: false, status: 404 } as unknown as Response;
      }) as typeof fetch;

      const inflightStatus = fetchPackfileStatusCached();
      clearClientDatasetCache();
      releaseStatus();
      await inflightStatus;
      // Next call must re-fetch because clearClientDatasetCache invalidated the in-flight write
      await fetchPackfileStatusCached();
      assert.equal(statusFetchCount, 2);

      // preferLocalPacks=false must skip /api/packfile/status and /api/packfile/entry in fetchVolumeCube
      requestedUrls.length = 0;
      clearClientDatasetCache();
      setPreferLocalOfflinePacks(false, storage);
      const syntheticCube = await fetchVolumeCube({
        engineMode: 'hf-cloud',
        object: CATALOG_OBJECTS[0],
        field: 'nH',
        center: [0, 0, 0],
        halfExtent: 100,
        lodLevel: 2,
      });
      assert.equal(syntheticCube.source, 'synthetic');
      assert.equal(
        requestedUrls.some((u) => u.includes('/api/packfile/')),
        false,
        'preferLocalPacks=false must not query /api/packfile/*',
      );

      // 4. Truncated >128-entry packs whose level=0 preview entries appear after index 128
      const truncOnly = buildOfflinePacksStatusSummary({
        telemetry: null,
        packStatus: {
          pack_dir_configured: true,
          pack_dir_exists: true,
          files: [
            {
              filename: 'archive_200.cgs-pack',
              valid: true,
              entry_count: 200,
              entries_truncated: true,
              entries: [{ object_id: 'other-halo', level: 2, field: 'nH', dims: [128, 128, 128], dtype: 'u8' }],
            },
          ],
          total_entries: 200,
          offline_ready: true,
        },
        browserOnline: true,
        preferLocalPacks: true,
      });
      assert.equal(
        truncOnly.previewPackReady,
        null,
        'truncated >128-entry pack without preview in prefix must not falsely report previewPackReady=false',
      );

      // probeOfflinePacksStatus paginates ?offset=128&limit=128 and detects level=0 <=64^3 past index 128
      const pagedMockFetch = (async (input: RequestInfo | URL) => {
        const u = String(input);
        if (u.includes('/api/telemetry')) {
          return new Response(JSON.stringify({ cache_files: 0, cache_mb: 0 }), { status: 200 });
        }
        if (u.includes('/api/packfile/status')) {
          const parsed = new URL(u, 'http://127.0.0.1');
          const offset = Number(parsed.searchParams.get('offset') ?? '0');
          return new Response(
            JSON.stringify({
              pack_dir_configured: true,
              pack_dir_exists: true,
              offline_ready: true,
              total_entries: 200,
              files: [
                {
                  filename: 'archive_200.cgs-pack',
                  valid: true,
                  entry_count: 200,
                  entries_truncated: offset === 0,
                  entries:
                    offset === 0
                      ? [{ object_id: 'other-halo', level: 2, field: 'nH', dims: [128, 128, 128], dtype: 'u8' }]
                      : [{ object_id: 'halo-preview', level: 0, field: 'nH', dims: [64, 64, 64], dtype: 'u8' }],
                },
              ],
            }),
            { status: 200 },
          );
        }
        return new Response('', { status: 404 });
      }) as typeof fetch;
      const probedTrunc = await probeOfflinePacksStatus('http://127.0.0.1:8790', pagedMockFetch);
      assert.equal(
        probedTrunc.previewPackReady,
        true,
        'probeOfflinePacksStatus must paginate truncated packs and detect level=0 preview past index 128',
      );

      // 5. Catalog object with vizBaseUrl/vizManifestUrl resolves local CGSPACK1 pack before remote manifest/cubes
      clearClientDatasetCache();
      setPreferLocalOfflinePacks(true, storage);
      const hostedObj = CATALOG_OBJECTS.find((o) => Boolean(o.vizBaseUrl && o.vizManifestUrl));
      assert.ok(hostedObj, 'expected catalog object with vizBaseUrl/vizManifestUrl');
      const seenUrls: string[] = [];
      const packVoxels = new Uint8Array([10, 40, 80, 120, 160, 200, 220, 250]);
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const u = String(input);
        seenUrls.push(u);
        if (u.includes('/api/packfile/status')) {
          return new Response(
            JSON.stringify({
              offline_ready: true,
              files: [
                {
                  filename: 'catalog_local.cgs-pack',
                  valid: true,
                  entry_count: 1,
                  entries: [{ object_id: hostedObj.id, level: 4, field: 'nH', dims: [2, 2, 2], dtype: 'u8' }],
                },
              ],
            }),
            { status: 200 },
          );
        }
        if (u.includes('/api/packfile/entry')) {
          return new Response(packVoxels.buffer, {
            status: 200,
            headers: {
              'content-type': 'application/octet-stream',
              'x-cgs-pack-dims': '2x2x2',
              'x-cgs-pack-dtype': 'u8',
            },
          });
        }
        throw new Error(`Unexpected remote fetch: ${u}`);
      }) as typeof fetch;

      const localPackCube = await fetchLocalPackfileVolumeCube({
        engineMode: 'hf-cloud',
        object: hostedObj,
        field: 'nH',
        center: [0, 0, 0],
        halfExtent: hostedObj.boxSize * 0.5,
        lodLevel: 4,
      });
      assert.ok(localPackCube, 'fetchLocalPackfileVolumeCube must resolve catalog object from local CGSPACK1');
      assert.equal(localPackCube.dim, 2);
      assert.equal(seenUrls.some((u) => u.includes('huggingface.co') || u.includes('manifest_v2.json')), false);

      // Verify FitsWorkspace, Viewport3D, unified3d, and vizload wire CGSPACK1 local pack resolution
      const fitsSrc = readFileSync(resolve(process.cwd(), 'src/components/FitsWorkspace.ts'), 'utf8');
      assert.match(fitsSrc, /fetchLocalPackfileVolumeCube\(/);
      const vpSrc = readFileSync(resolve(process.cwd(), 'src/components/Viewport3D.ts'), 'utf8');
      assert.match(vpSrc, /prefer_local:/);
      const u3dSrc = readFileSync(resolve(process.cwd(), '..', 'portals/unified3d/index.html'), 'utf8');
      assert.match(u3dSrc, /\/api\/packfile\/status/);
      const vizloadSrc = readFileSync(resolve(process.cwd(), '..', 'portals/shared/js/vizload.js'), 'utf8');
      assert.match(vizloadSrc, /\/api\/packfile\/entry/);
    } finally {
      clearClientDatasetCache();
      globalThis.fetch = prevFetch;
      if (prevStorage === undefined) {
        delete (globalThis as Record<string, unknown>).localStorage;
      } else {
        (globalThis as Record<string, unknown>).localStorage = prevStorage;
      }
    }
  });
});

describe('R8 Track 7: offlineDataPacks hardening (corrupt metadata, URL/path validation, prototype safety)', () => {
  it('handles corrupt/missing/negative/non-finite pack metadata and non-string storage values cleanly', () => {
    const weirdStorage = {
      getItem: () => 123 as unknown as string,
      length: Number.POSITIVE_INFINITY,
      key: () => 456 as unknown as string,
      removeItem: () => {
        throw new Error('must not be called');
      },
      clear: () => {},
      setItem: () => {},
    } as unknown as Storage;
    assert.equal(getPreferLocalOfflinePacks(weirdStorage), true);
    assert.equal(clearBrowserDatasetMetadataCache(weirdStorage).storageKeysRemoved, 0);

    // Non-object telemetry/packStatus must not report serverReachable = true
    const scalarSummary = buildOfflinePacksStatusSummary({
      telemetry: 'bad' as unknown as null,
      packStatus: [] as unknown as null,
      browserOnline: true,
      preferLocalPacks: true,
      browserMemoryCacheBytes: Number.NaN,
    });
    assert.equal(scalarSummary.serverReachable, false);
    assert.equal(scalarSummary.browserMemoryCacheBytes, 0);

    // Negative/non-finite sizes fall through to next valid field; null/scalar/blank/empty pack entries ignored
    const mixedSummary = buildOfflinePacksStatusSummary({
      telemetry: { cache_files: -3, cache_mb: Number.NaN },
      packStatus: {
        pack_dir_configured: true,
        total_mb: -5,
        total_bytes: Number.POSITIVE_INFINITY,
        total_size_bytes: 10 * 1024 * 1024,
        total_entries: -1,
        packs: [
          null,
          undefined,
          42,
          '   ',
          {},
          { filename: 'bad.cgs-pack', valid: false },
          { filename: 'str-valid.cgs-pack', valid: 'false' as unknown as boolean },
          { filename: 'good.cgs-pack', valid: true, entry_count: Number.POSITIVE_INFINITY },
        ],
        browser_unused: true,
      } as never,
      browserOnline: true,
      preferLocalPacks: true,
      browserMemoryCacheBytes: -100,
    });
    assert.equal(mixedSummary.cacheFiles, null);
    assert.equal(mixedSummary.packMb, 10);
    assert.equal(mixedSummary.cacheMb, 10);
    assert.equal(mixedSummary.localPackCount, 1);
    assert.equal(mixedSummary.totalEntries, null);
    assert.equal(mixedSummary.browserMemoryCacheBytes, 0);
    assert.equal(mixedSummary.previewPackReady, false);

    // Non-integer preview dims must not satisfy <=64^3 preview detection
    const fracDimsSummary = buildOfflinePacksStatusSummary({
      telemetry: null,
      packStatus: {
        pack_dir_configured: true,
        files: [
          {
            filename: 'volume.cgs-pack',
            valid: true,
            entry_count: 1,
            entries: [{ level: 0, dims: [64.5, 64, 64] }],
          },
        ],
      },
      browserOnline: true,
      preferLocalPacks: true,
    });
    assert.equal(fracDimsSummary.previewPackReady, false);

    // Hand-constructed summary with NaN/negative values renders safely
    const badRender = renderOfflinePackTiersHtml({
      ...mixedSummary,
      localPackCount: -2,
      cacheMb: Number.NaN,
    });
    assert.equal(badRender.includes('NaN'), false);
    assert.equal(badRender.includes('-2 pack'), false);
  });

  it('rejects unsafe apiBase URLs, traversal/scheme pack_dir paths, and non-object JSON bodies', async () => {
    let fetchCalls = 0;
    const countingFetch = (async () => {
      fetchCalls += 1;
      return new Response(JSON.stringify(['not-an-object']), { status: 200 });
    }) as typeof fetch;

    for (const badBase of [
      'javascript:alert(1)',
      'data:text/html,hi',
      'file:///etc/passwd',
      '//evil.example.com',
      'http://user:pass@127.0.0.1:8790',
      'http://127.0.0.1:8790/../secret',
      'http://127.0.0.1:8790/%2e%2e/secret',
      'http://127.0.0.1:8790/..%2fsecret',
      'http://127.0.0.1:8790/%2e%2e%2fsecret',
      'http://127.0.0.1:8790/..%5csecret',
      'http://127.0.0.1:8790/%252e%252e%252fsecret',
      'http://127.0.0.1:8790?x=1',
      '/api\r\n/bad',
      '/../escape',
      '/proxy%2f..%2fsecret',
      '/proxy%2f%2e%2e',
    ]) {
      const res = await probeOfflinePacksStatus(badBase, countingFetch);
      assert.equal(res.serverReachable, false, `must reject unsafe apiBase: ${badBase}`);
    }
    assert.equal(fetchCalls, 0, 'unsafe apiBase must never invoke fetchImpl');

    // Valid trailing slash is normalized (no //api/...) and valid same-origin "" / relative prefix work
    const seenUrls: string[] = [];
    const okFetch = (async (input: RequestInfo | URL) => {
      seenUrls.push(String(input));
      return new Response(JSON.stringify(['corrupt-array']), { status: 200 });
    }) as typeof fetch;
    const slashRes = await probeOfflinePacksStatus('http://127.0.0.1:8790/', okFetch);
    assert.equal(slashRes.serverReachable, false, 'JSON array payload must be treated as corrupt/null');
    assert.deepEqual(seenUrls, [
      'http://127.0.0.1:8790/api/telemetry',
      'http://127.0.0.1:8790/api/packfile/status',
    ]);

    seenUrls.length = 0;
    await probeOfflinePacksStatus('', okFetch);
    assert.deepEqual(seenUrls, ['/api/telemetry', '/api/packfile/status']);

    seenUrls.length = 0;
    await probeOfflinePacksStatus('/proxy/', okFetch);
    assert.deepEqual(seenUrls, ['/proxy/api/telemetry', '/proxy/api/packfile/status']);

    // cache_dir / pack_dir rejects traversal, control chars, and non-drive URI schemes
    for (const badDir of ['../../etc', '/data/\x00packs', 'javascript:alert(1)', 'file:///tmp/packs']) {
      const s = buildOfflinePacksStatusSummary({
        telemetry: null,
        packStatus: { pack_dir: badDir, cache_dir: '/safe/packs' },
        browserOnline: true,
        preferLocalPacks: true,
      });
      assert.equal(s.cacheDir, '/safe/packs', `unsafe pack_dir must be skipped: ${badDir}`);
    }
    const winDir = buildOfflinePacksStatusSummary({
      telemetry: null,
      packStatus: { pack_dir: 'C:\\Users\\astro\\cgs-packs' },
      browserOnline: true,
      preferLocalPacks: true,
    });
    assert.equal(winDir.cacheDir, 'C:\\Users\\astro\\cgs-packs');

    // Traversal preview filename must not trigger previewPackReady or localPackCount
    const traversalPreview = buildOfflinePacksStatusSummary({
      telemetry: null,
      packStatus: {
        pack_dir_configured: true,
        files: [{ filename: '../preview64.cgs-pack', valid: true }],
      },
      browserOnline: true,
      preferLocalPacks: true,
    });
    assert.equal(traversalPreview.previewPackReady, false);
    assert.equal(traversalPreview.localPackCount, 0);
  });

  it('uses prototype-safe lookups and halts pagination when server stalls with zero new entries', async () => {
    const proto = {
      total_mb: 999,
      pack_count: 77,
      preview_pack_ready: true,
      pack_dir: '/evil/proto',
      valid: false,
      level: 0,
      dims: [16, 16, 16],
      filename: 'preview_proto.cgs-pack',
    };
    const statusObj = Object.create(proto) as Record<string, unknown>;
    statusObj.files = [Object.create(proto)];
    const summary = buildOfflinePacksStatusSummary({
      telemetry: Object.create({ cache_files: 55, cache_mb: 123 }),
      packStatus: statusObj,
      browserOnline: true,
      preferLocalPacks: true,
    });
    assert.equal(summary.cacheFiles, null);
    assert.equal(summary.cacheMb, null);
    assert.equal(summary.localPackCount, 0);
    assert.equal(summary.previewPackReady, false);
    assert.equal(summary.cacheDir, null);

    // Null-prototype packStatus + filename "__proto__" during pagination + stall break
    let pageCalls = 0;
    const stallFetch = (async (input: RequestInfo | URL) => {
      const u = String(input);
      if (u.includes('/api/telemetry')) {
        return new Response(JSON.stringify({ cache_files: 0, cache_mb: 0 }), { status: 200 });
      }
      if (u.includes('offset=')) {
        pageCalls += 1;
        return new Response(
          JSON.stringify({
            files: [{ filename: '__proto__', valid: true, entries_truncated: true, entries: [] }],
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          pack_dir_configured: true,
          files: [
            {
              filename: '__proto__',
              valid: true,
              entry_count: 200,
              entries_truncated: true,
              entries: [{ level: 2, dims: [128, 128, 128] }],
            },
          ],
        }),
        { status: 200 },
      );
    }) as typeof fetch;

    const stalled = await probeOfflinePacksStatus('http://127.0.0.1:8790', stallFetch);
    assert.equal(pageCalls, 1, 'pagination must stop immediately when page yields zero new entries');
    assert.equal(stalled.previewPackReady, null);

    // Pagination succeeds cleanly when filename is "constructor" and page 1 supplies preview entry
    const ctorFetch = (async (input: RequestInfo | URL) => {
      const u = String(input);
      if (u.includes('/api/telemetry')) {
        return new Response(JSON.stringify({ cache_files: 0, cache_mb: 0 }), { status: 200 });
      }
      if (u.includes('offset=128')) {
        return new Response(
          JSON.stringify({
            files: [
              {
                filename: 'constructor',
                valid: true,
                entries_truncated: false,
                entries: [{ level: 0, dims: [32, 32, 32] }],
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          pack_dir_configured: true,
          files: [
            {
              filename: 'constructor',
              valid: true,
              entry_count: 150,
              entries_truncated: true,
              entries: [{ level: 2, dims: [128, 128, 128] }],
            },
          ],
        }),
        { status: 200 },
      );
    }) as typeof fetch;
    const ctorSummary = await probeOfflinePacksStatus('http://127.0.0.1:8790', ctorFetch);
    assert.equal(ctorSummary.previewPackReady, true);
  });
});
