import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, test } from 'node:test';
import vm from 'node:vm';

import { gpuTierText, resetGpuTierInfo, setGpuTierInfo } from '../lib/gpuTierInfo';

const REPO_ROOT = resolve(process.cwd(), '..');
const PORTALS = ['cgm', 'icm', 'igm', 'ism'] as const;
const read = (rel: string) => readFileSync(resolve(REPO_ROOT, rel), 'utf8');

const UA_MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15';
const UA_IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1';
const UA_IPAD = UA_MAC; // iPadOS asks for the desktop site: Macintosh UA, but it has touch
const UA_WIN = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124.0 Safari/537.36';

interface Env { ua?: string; platform?: string; touch?: number; mem?: number; cores?: number; search?: string; store?: Record<string, string>; tngLost?: boolean; coarse?: boolean; quality?: string }

/** Run the real inline #tier-gate of a portal page in a fake window; returns window.tngTier and the html dataset. */
function runGate(portal: string, env: Env = {}) {
  const html = read(`portals/${portal}/index.html`);
  const m = /<script id="tier-gate">([\s\S]*?)<\/script>/.exec(html);
  assert.ok(m, `${portal}: tier-gate script present`);
  const store = { ...(env.store ?? {}) };
  const dataset: Record<string, string> = {};
  const win: Record<string, unknown> = {
    navigator: { userAgent: env.ua ?? UA_MAC, platform: env.platform ?? 'MacIntel', maxTouchPoints: env.touch ?? 0, deviceMemory: env.mem, hardwareConcurrency: env.cores ?? 8 },
    matchMedia: (q: string) => ({ matches: !!env.coarse && q === '(pointer: coarse)' }),
    sessionStorage: { getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => { store[k] = v; } },
    tngLost: env.tngLost,
    // these tests cover the Auto rules; the Render quality default (Full on a desktop) is tested in renderQualityParity.test.ts
    localStorage: { getItem: () => JSON.stringify({ v: 1, host: { renderQuality: env.quality ?? 'auto' } }) },
  };
  const ctx = { window: win, document: { documentElement: { dataset } }, location: { search: env.search ?? '' }, localStorage: win.localStorage, URLSearchParams, Date, JSON, Number, String, Math, RegExp };
  vm.runInNewContext(`(function(window){ var navigator=window.navigator, sessionStorage=window.sessionStorage, matchMedia=window.matchMedia; ${m![1]} })(window)`, ctx);
  return { T: win.tngTier as { decide: (s: unknown) => string; why: (s: unknown) => [string, string]; signals: (gl: unknown) => unknown; probed: (g: unknown) => string; apply: () => string }, dataset };
}

const tierFor = (portal: string, renderer: string | null, env: Env = {}) => {
  const { T } = runGate(portal, env);
  return T.decide(T.signals(renderer === null ? null : { renderer }));
};

describe('inline tier gate classifies by device, not by the "Apple GPU" string', () => {
  for (const p of PORTALS) {
    test(`${p}: Apple GPU on a Mac (WKWebView / Safari) is high`, () => {
      assert.equal(tierFor(p, 'Apple GPU'), 'high');
    });
    test(`${p}: Apple GPU on an iPhone stays mid`, () => {
      assert.equal(tierFor(p, 'Apple GPU', { ua: UA_IPHONE, platform: 'iPhone', touch: 5, cores: 6 }), 'mid');
    });
    test(`${p}: Apple GPU on an iPad (desktop-class UA with touch) stays mid`, () => {
      assert.equal(tierFor(p, 'Apple GPU', { ua: UA_IPAD, touch: 5, cores: 8 }), 'mid');
    });
    test(`${p}: Chrome ANGLE Apple M3 is high`, () => {
      assert.equal(tierFor(p, 'ANGLE (Apple, ANGLE Metal Renderer: Apple M3, Unspecified Version)'), 'high');
    });
    test(`${p}: SwiftShader (probe says stills) is low`, () => {
      const { T } = runGate(p, { ua: UA_WIN, platform: 'Win32' });
      assert.equal(T.decide(T.signals({ renderer: 'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device), SwiftShader driver)', stills: true })), 'low');
    });
    test(`${p}: NVIDIA is high, Intel UHD is mid`, () => {
      const env = { ua: UA_WIN, platform: 'Win32' };
      assert.equal(tierFor(p, 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3080 Direct3D11 vs_5_0 ps_5_0)', env), 'high');
      assert.equal(tierFor(p, 'ANGLE (Intel, Intel(R) UHD Graphics 620 Direct3D11 vs_5_0 ps_5_0)', env), 'mid');
    });
    test(`${p}: unknown (no probe yet) stays mid, on a Mac too`, () => {
      assert.equal(tierFor(p, null), 'mid');
    });
    test(`${p}: "Apple GPU" on a non-Apple desktop does not get the Mac pass`, () => {
      assert.equal(tierFor(p, 'Apple GPU', { ua: UA_WIN, platform: 'Win32' }), 'mid');
    });
  }

  test('why() names the reason and the dataset carries it', () => {
    const { T, dataset } = runGate('cgm');
    T.probed({ renderer: 'Apple GPU' });
    assert.equal(dataset.tier, 'high');
    assert.match(dataset.tierWhy, /Mac with Apple GPU/);
  });

  test('?tier= overrides everything and says so', () => {
    for (const t of ['low', 'mid', 'high']) {
      const { dataset } = runGate('igm', { search: `?tier=${t}`, ua: UA_IPHONE, touch: 5 });
      assert.equal(dataset.tier, t);
      assert.match(dataset.tierWhy, /override/);
    }
    assert.notEqual(runGate('cgm', { search: '?tier=banana' }).dataset.tier, 'banana');
  });

  for (const p of PORTALS) {
  test(`${p}: a context loss earlier in this load or within 15 minutes is low; an older "1" flag still forces low (hand-set, e2e scripts)`, () => {
    assert.equal(tierFor(p, 'Apple GPU', { tngLost: true }), 'low');
    assert.equal(tierFor(p, 'Apple GPU', { store: { 'tng50.gpuLite': String(Date.now() - 60_000) } }), 'low');
    assert.equal(tierFor(p, 'Apple GPU', { store: { 'tng50.gpuLite': String(Date.now() - 3_600_000) } }), 'high');
    assert.equal(tierFor(p, 'Apple GPU', { store: { 'tng50.gpuLite': '1' } }), 'low');
  });
  }
});

describe('viewer3d.js tier helpers and context-loss stickiness (real source, all four portals)', () => {
  for (const p of PORTALS) {
    const src = read(`portals/${p}/js/viewer3d.js`);
    const helpers = src.slice(src.indexOf('const LITE_KEY'), src.indexOf('const reduced = '));
    const lossBlock = /const nLost = [\s\S]*?\n    \}\n/.exec(src)?.[0] ?? '';

    const make = (dataset: Record<string, string>, win: Record<string, unknown>, search = '') => {
      const store: Record<string, string> = {};
      const ctx = {
        window: win, document: { documentElement: { dataset } }, location: { search }, URLSearchParams, Date, Number, Object,
        sessionStorage: { getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => { store[k] = v; } },
        matchMedia: () => ({ matches: false }), navigator: { userAgent: UA_MAC, maxTouchPoints: 0 }, store, renderQualityMode: () => 'auto',
      };
      vm.runInNewContext(`${helpers}; this.isMobile = isMobile; this.pageTier = pageTier; this.tierWhy = tierWhy;
        this.lost = function () { ${lossBlock} };`, ctx);
      return ctx as unknown as { isMobile: () => boolean; pageTier: () => string | null; tierWhy: () => string; lost: () => void; store: Record<string, string> };
    };

    test(`${p}: helpers and loss block found`, () => {
      assert.ok(helpers.includes('urlTier') && lossBlock.includes('tngLostN'));
    });
    test(`${p}: ?tier= works without a page gate; mid and low are mobile, high is not`, () => {
      assert.equal(make({}, {}, '?tier=high').isMobile(), false);
      assert.equal(make({}, {}, '?tier=mid').isMobile(), true);
      assert.equal(make({}, {}, '?tier=low').pageTier(), 'low');
      assert.match(make({}, {}, '?tier=low').tierWhy(), /override/);
    });
    test(`${p}: one lost context on the high tier is not remembered`, () => {
      const win: Record<string, unknown> = {};
      const v = make({ tier: 'high' }, win);
      v.lost();
      assert.equal(win.tngLost, undefined);
      assert.deepEqual(v.store, {});
      assert.equal(v.isMobile(), false);
    });
    test(`${p}: a second loss on the high tier is the safety net: lite for this load, marker stored`, () => {
      const win: Record<string, unknown> = {};
      const v = make({ tier: 'high' }, win);
      v.lost(); v.lost();
      assert.equal(win.tngLost, true);
      assert.ok(Date.now() - Number(v.store['tng50.gpuLite']) < 5000);
    });
    test(`${p}: a loss off the high tier marks this load lite but not the session`, () => {
      const win: Record<string, unknown> = {};
      const v = make({ tier: 'mid' }, win);
      v.lost();
      assert.equal(win.tngLost, true);
      assert.deepEqual(v.store, {});
    });
    test(`${p}: with no page gate, a "1" flag forces mobile, an hour-old marker does not`, () => {
      const v = make({}, {});
      v.store['tng50.gpuLite'] = '1';
      assert.equal(v.isMobile(), true);
      v.store['tng50.gpuLite'] = String(Date.now() - 3_600_000);
      assert.equal(v.isMobile(), false);
    });
  }
});

describe('Copy Diagnostics readout', () => {
  test('3D tier line: tier, why, GPU and pixel ratio; bad input ignored', () => {
    resetGpuTierInfo();
    assert.equal(gpuTierText(), undefined);
    setGpuTierInfo({ tier: 'banana', renderer: 'x' });
    assert.equal(gpuTierText(), undefined);
    setGpuTierInfo({ tier: 'high', why: 'Mac with Apple GPU (M-series)', renderer: 'Apple GPU', dpr: 2 });
    assert.equal(gpuTierText(), 'high (Mac with Apple GPU (M-series)); GPU "Apple GPU"; pixel ratio 2');
    resetGpuTierInfo();
  });
});
