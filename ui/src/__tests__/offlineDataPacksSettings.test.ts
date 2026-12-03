import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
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
  it('combines telemetry and optional /api/offline-packs/status when both succeed', async () => {
    const mockFetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/api/offline-packs/status')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            pack_count: 3,
            preview_pack_ready: true,
            total_mb: 142.5,
            cache_dir: '~/.cache/cosmic-gas-studio',
          }),
        } as unknown as Response;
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
    assert.equal(status.localPackCount, 3);
    assert.equal(status.cacheFiles, 12);
    assert.equal(status.cacheMb, 142.5);
    assert.equal(status.previewPackReady, true);
    assert.match(status.summaryLine, /3 local packs detected/);
    assert.match(status.summaryLine, /142\.5 MB local cache/);
  });

  it('degrades cleanly when optional /api/offline-packs/status returns 404', async () => {
    const mockFetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/api/offline-packs/status')) {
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
    assert.equal(status.cacheFiles, 7);
    assert.equal(status.cacheMb, 18.4);
    assert.match(status.summaryLine, /7 cached SSD files/);
    assert.match(status.summaryLine, /18\.4 MB local cache/);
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
});

describe('Wave 84E: 3-tier overview and Calm Graphite UX invariants', () => {
  it('renders all 3 required offline pack tiers and CLI command cleanly', () => {
    assert.equal(OFFLINE_PACK_TIERS.length, 3);
    const html = renderOfflinePackTiersHtml();
    assert.match(html, /Tier 1: Built-in Analytic \+ 64\^3 Preview Pack \(~15 MB\)/);
    assert.match(html, /Tier 2: Local 256\^3 Packfile Cache \(microsecond mmap reads\)/);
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
});
