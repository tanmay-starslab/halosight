import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { TngApiTab } from '../components/TngApiTab';
import { withDom } from '../test/domHarness';

import {
  clearTngApiKey,
  getTngSessionApiKey,
  isTngRememberKeyLocally,
  resetTngKeyStateForTests,
  setTngRememberKeyLocally,
  setTngSessionApiKey,
} from '../state/tngKey';
import {
  classifyTngHttpError,
  FALLBACK_SALSA_CATALOG,
  FALLBACK_SALSA_SIMULATIONS,
  fetchTngSpectrum,
  fetchWithRetryBackoff,
  filterConfigsForSimulation,
  normalizeTngLoadMode,
  resolveSimulationSelectionForLoadMode,
} from '../lib/tngSpectraClient';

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

describe('Wave 87B TNG API Persistence, Multi-Field Search & SALSA Catalog Parity', () => {
  let ls: MemoryStorage;
  let ss: MemoryStorage;
  let prevLocalStorageDesc: PropertyDescriptor | undefined;
  let prevSessionStorageDesc: PropertyDescriptor | undefined;

  beforeEach(() => {
    prevLocalStorageDesc = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    prevSessionStorageDesc = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
    ls = new MemoryStorage();
    ss = new MemoryStorage();
    Object.defineProperty(globalThis, 'localStorage', {
      value: ls,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, 'sessionStorage', {
      value: ss,
      configurable: true,
      writable: true,
    });
    resetTngKeyStateForTests();
  });

  afterEach(() => {
    resetTngKeyStateForTests();
    if (prevLocalStorageDesc) {
      Object.defineProperty(globalThis, 'localStorage', prevLocalStorageDesc);
    } else {
      delete (globalThis as Record<string, unknown>).localStorage;
    }
    if (prevSessionStorageDesc) {
      Object.defineProperty(globalThis, 'sessionStorage', prevSessionStorageDesc);
    } else {
      delete (globalThis as Record<string, unknown>).sessionStorage;
    }
  });

  it('persists TNG API key across browser sessions with Remember key locally and Clear saved key', () => {
    assert.equal(isTngRememberKeyLocally(), true);
    setTngSessionApiKey('tng-wave87b-secret-token');
    assert.equal(ls.getItem('cgs_tng_api_key'), 'tng-wave87b-secret-token');
    assert.equal(ss.getItem('cgs_tng_session_api_key'), null);

    // Simulate closing tab / new browser session
    ss.clear();
    resetTngKeyStateForTests();
    assert.equal(getTngSessionApiKey(), 'tng-wave87b-secret-token');

    // Unchecking Remember key locally moves key out of localStorage into sessionStorage
    setTngRememberKeyLocally(false);
    assert.equal(isTngRememberKeyLocally(), false);
    assert.equal(ls.getItem('cgs_tng_api_key'), null);
    assert.equal(ss.getItem('cgs_tng_session_api_key'), 'tng-wave87b-secret-token');

    // Re-enabling Remember key locally persists back to localStorage
    setTngRememberKeyLocally(true);
    assert.equal(isTngRememberKeyLocally(), true);
    assert.equal(ls.getItem('cgs_tng_api_key'), 'tng-wave87b-secret-token');

    // Clear saved key wipes memory, localStorage, and sessionStorage
    clearTngApiKey();
    assert.equal(getTngSessionApiKey(), undefined);
    assert.equal(ls.getItem('cgs_tng_api_key'), null);
    assert.equal(ss.getItem('cgs_tng_session_api_key'), null);
  });

  it('normalizes SALSA load modes (both, spectra-only, cutout-only) and exposes EAGLE & SIMBA catalogs', () => {
    assert.equal(normalizeTngLoadMode('both'), 'cutout_and_spectra');
    assert.equal(normalizeTngLoadMode('cutout_and_spectra'), 'cutout_and_spectra');
    assert.equal(normalizeTngLoadMode('spectra-only'), 'spectra_only');
    assert.equal(normalizeTngLoadMode('spectra_only'), 'spectra_only');
    assert.equal(normalizeTngLoadMode('cutout-only'), 'cutout_only');
    assert.equal(normalizeTngLoadMode('cutout_only'), 'cutout_only');

    const simNames = FALLBACK_SALSA_SIMULATIONS.map((s) => s.name);
    assert.ok(simNames.includes('TNG50-1'));
    assert.ok(simNames.includes('TNG-Cluster'));
    assert.ok(simNames.includes('Eagle100-1'));
    assert.ok(simNames.includes('Simba100-1'));

    const eagleConfigs = filterConfigsForSimulation(
      'Eagle100-1',
      FALLBACK_SALSA_CATALOG.sightline_configs,
      FALLBACK_SALSA_SIMULATIONS,
    );
    assert.deepEqual(
      eagleConfigs.map((c) => c.key),
      ['n1000d2-fullbox'],
    );

    const simbaConfigs = filterConfigsForSimulation(
      'Simba100-1',
      FALLBACK_SALSA_CATALOG.sightline_configs,
      FALLBACK_SALSA_SIMULATIONS,
    );
    assert.deepEqual(
      simbaConfigs.map((c) => c.key),
      ['n1000d2-fullbox'],
    );

    const spectraSelection = resolveSimulationSelectionForLoadMode(
      'spectra_only',
      [{ name: 'TNG50-1' }, { name: 'TNG100-1' }],
      FALLBACK_SALSA_SIMULATIONS,
      'Eagle100-1',
    );
    assert.equal(spectraSelection.selectedSim, 'Eagle100-1');
    assert.ok(spectraSelection.allowedNames.includes('Eagle100-1'));
    assert.ok(spectraSelection.allowedNames.includes('Simba100-1'));
  });

  it('classifies HTTP 403/404/503/504 with actionable user messages and retries transient 503/504', async () => {
    const e403 = classifyTngHttpError(403);
    assert.equal(e403.category, 'auth_forbidden');
    assert.equal(e403.retryable, false);
    assert.ok(e403.message.includes('HTTP 403'));
    assert.ok(e403.hint.includes('Clear saved key'));

    const e404 = classifyTngHttpError(404);
    assert.equal(e404.category, 'not_found');
    assert.equal(e404.retryable, false);
    assert.ok(e404.hint.includes('Eagle100-1'));
    assert.ok(e404.hint.includes('Simba100-1'));

    const e503 = classifyTngHttpError(503);
    assert.equal(e503.category, 'service_unavailable');
    assert.equal(e503.retryable, true);
    assert.ok(e503.message.includes('HTTP 503'));

    const e504 = classifyTngHttpError(504);
    assert.equal(e504.category, 'gateway_timeout');
    assert.equal(e504.retryable, true);
    assert.ok(e504.message.includes('HTTP 504'));

    // Verify retry/backoff succeeds after transient 503 and 504
    let calls = 0;
    let observedUrl = '';
    const mockFetch: typeof fetch = async (input) => {
      observedUrl = String(input);
      calls += 1;
      if (calls === 1) {
        return new Response(JSON.stringify({ error: 'busy' }), {
          status: 503,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (calls === 2) {
        return new Response(JSON.stringify({ error: 'timeout' }), {
          status: 504,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ ok: true, sim: 'Eagle100-1' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    };

    const res = await fetchWithRetryBackoff(
      'http://localhost:8790/api/tng/spectra/fetch',
      { method: 'POST', headers: { 'x-tng-api-key': 'secret-never-in-url' } },
      { fetchImpl: mockFetch, maxRetries: 2, retryDelayMs: 1 },
    );
    assert.equal(res.status, 200);
    assert.equal(calls, 3);
    assert.ok(!observedUrl.includes('secret-never-in-url'));

    // Verify fetchTngSpectrum surfaces actionable 403 without retrying
    let forbiddenCalls = 0;
    await assert.rejects(
      () =>
        fetchTngSpectrum(
          { sim: 'Eagle100-1', z_tag: '0.0', config: 'n1000d2-fullbox', instrument: 'COS-G130M', ion: 'OVI', index: 0 },
          'bad-key',
          {
            apiBase: 'http://localhost:8790',
            maxRetries: 2,
            retryDelayMs: 1,
            fetchImpl: async (input) => {
              assert.ok(!String(input).includes('bad-key'));
              forbiddenCalls += 1;
              return new Response(JSON.stringify({ error: 'Forbidden' }), {
                status: 403,
                headers: { 'Content-Type': 'application/json' },
              });
            },
          },
        ),
      /Clear saved key|tng-project\.org/,
    );
    assert.equal(forbiddenCalls, 1);
  });

  it('mounted TngApiTab renders all 14 multi-field search keys and Calm Graphite UX invariants', async () => {
    await withDom(async ({ document }) => {
      const tab = new TngApiTab({ onOpenCutout: async () => {} });
      document.body.appendChild(tab.el);
      try {
        const html = tab.el.innerHTML;
        const requiredFields = [
          'mass_log_msun',
          'mass_stars',
          'mass_gas',
          'mass_dm',
          'sfr',
          'halfmassrad',
          'halfmassrad_stars',
          'vmax',
          'veldisp',
          'gasmetallicity',
          'starmetallicity',
          'primary_flag',
          'subhaloflag',
          'id',
        ];
        for (const field of requiredFields) {
          assert.ok(
            new RegExp(`["'\\s>(]${field}["'\\s<)]`).test(html),
            `TngApiTab must render search field '${field}'`,
          );
        }

        const text = tab.el.textContent ?? '';
        assert.ok(text.includes('Remember key locally'));
        assert.ok(text.includes('Clear saved key'));

        const modes = [...tab.el.querySelectorAll('[data-mode-alias]')].map((e) => e.getAttribute('data-mode-alias'));
        assert.deepEqual(modes, ['cutout-only', 'spectra-only', 'both']);

        // Calm Graphite UX invariants: zero raw title=, uses data-tooltip, zero middle dots or bullets
        assert.equal(tab.el.querySelectorAll('[title]').length, 0, 'TngApiTab must not render raw title attributes');
        assert.ok(tab.el.querySelectorAll('[data-tooltip]').length > 0, 'TngApiTab must use data-tooltip');
        assert.equal(text.includes('\u00b7'), false, 'no middle dot in rendered text');
        assert.equal(text.includes('\u2022'), false, 'no bullet in rendered text');
      } finally {
        tab.destroy();
      }
    });
  });

  it('keeps TngApiTab source free of .title assignment (no native tooltips set from script)', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/components/TngApiTab.ts'), 'utf8');
    assert.equal(/\.title\s*=/.test(src), false, 'TngApiTab.ts must not assign .title =');
    assert.equal(/\btitle="/.test(src), false, 'TngApiTab.ts must not contain raw title="..."');
    // Source-level on purpose: the mounted test only sees the initial render, not error/result states built later.
    assert.equal(src.includes('\u00b7'), false, 'TngApiTab.ts must not contain middle dot');
    assert.equal(src.includes('\u2022'), false, 'TngApiTab.ts must not contain bullet');
  });

  it('keeps the TngApiTab fallback search fields identical to the server allowlist', () => {
    const ui = readFileSync(resolve(process.cwd(), 'src/components/TngApiTab.ts'), 'utf8');
    const rs = readFileSync(resolve(process.cwd(), '../crates/cgs-server/src/tng_api.rs'), 'utf8');
    const uiBlock = ui.slice(ui.indexOf('const FALLBACK_SEARCH_FIELDS'), ui.indexOf('interface ScienceSearchPreset'));
    const rsBlock = rs.slice(rs.indexOf('pub const TNG_SEARCH_FIELDS'), rs.indexOf('pub fn lookup_search_field'));
    const uiKeys = [...uiBlock.matchAll(/\{ key: '(\w+)'/g)].map((m) => m[1]);
    const rsKeys = [...rsBlock.matchAll(/key: "(\w+)"/g)].map((m) => m[1]);
    assert.ok(rsKeys.length >= 79, `expected the full API field list, got ${rsKeys.length}`);
    assert.deepEqual([...uiKeys].sort(), [...rsKeys].sort());
    // Keys tng-project.org silently ignores must not come back.
    for (const dead of ['bhmass', 'gasmetallicityhalf', 'starmetallicityhalf']) {
      assert.ok(!uiKeys.includes(dead), dead);
    }
  });
});
