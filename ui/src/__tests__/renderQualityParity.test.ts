// Desktop render parity: the tier gate, the host governor, the Render quality setting and the render info lines.
// The inline tier-gate script and viewer3d.js are read as source on purpose: they need a page and a GL context.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import vm from 'node:vm';

// @ts-expect-error -- plain JS portal modules without type declarations
import { WEAK_GPU_RE, isHandheld, storedRenderQuality } from '../../../portals/shared/js/renderQuality.js';
// @ts-expect-error -- plain JS portal modules without type declarations
import { rgbSurvived, PREMUL_WEBP } from '../../../portals/shared/js/renderInfo.js';
import { AdaptiveFpsGovernor, classifyDeviceTier } from '../lib/adaptiveFpsGovernor';
import { DECODE_LABELS, renderInfoLines } from '../lib/renderInfo';
import { diagnosticsLines, type Diagnostics } from '../lib/feedbackReport';
import { isHandheldClient } from '../lib/renderQuality';
import { sanitizeDisplayPrefs } from '../state/displayPrefs';

const ROOT = resolve(process.cwd(), '..');
const APPLE = ['Apple GPU', 'ANGLE (Apple, ANGLE Metal Renderer: Apple M3, Unspecified Version)', 'Apple M3'];

/** decide() and WEAK of the inline tier-gate script of a portal page, run in a bare context. */
function tierGate(scale: string) {
  const html = readFileSync(resolve(ROOT, `portals/${scale}/index.html`), 'utf8');
  const m = /<script id="tier-gate">([\s\S]*?)<\/script>/.exec(html);
  assert.ok(m, `${scale}: tier-gate script`);
  const win: Record<string, unknown> = {
    navigator: {}, location: { search: '' }, sessionStorage: {}, localStorage: {}, matchMedia: () => ({ matches: false }),
    document: { documentElement: { dataset: {} } },
  };
  win.window = win;
  vm.runInNewContext(m![1].replace('})(window);', '})(window);'), { ...win, window: win, document: win.document, URLSearchParams, JSON });
  return (win.tngTier as { decide: (s: Record<string, unknown>) => string });
}
const desktop = { mem: 8, cores: 10, saveData: false, net: '', lost: false, mobile: false, desk: true };

describe('tier gate', () => {
  for (const scale of ['cgm', 'icm', 'igm', 'ism']) {
    it(`${scale}: an Apple GPU string is a desktop, not mid`, () => {
      const { decide } = tierGate(scale);
      for (const renderer of APPLE) assert.equal(decide({ ...desktop, gl: { renderer } }), 'high', renderer);
    });
    it(`${scale}: phones and iPads stay mid even with an Apple GPU, weak GPUs stay mid`, () => {
      const { decide } = tierGate(scale);
      assert.equal(decide({ ...desktop, mobile: true, desk: false, gl: { renderer: 'Apple GPU' } }), 'mid');
      assert.equal(decide({ ...desktop, gl: { renderer: 'Mali-G78' } }), 'mid');
    });
    it(`${scale}: Full is high and ignores a sticky lite, Low power is low, Auto keeps the old rules`, () => {
      const { decide } = tierGate(scale);
      const gl = { renderer: 'Mali-G78' };
      assert.equal(decide({ ...desktop, gl, quality: 'full' }), 'high');
      assert.equal(decide({ ...desktop, gl, quality: 'full', lost: true }), 'high');
      assert.equal(decide({ ...desktop, gl, quality: 'low-power' }), 'low');
      assert.equal(decide({ ...desktop, gl, quality: 'auto', lost: true }), 'low');
      assert.equal(decide({ ...desktop, gl: { renderer: 'x', stills: true }, quality: 'full' }), 'low', 'software GL is never Full');
    });
  }
  it('the shared WEAK_GPU_RE is the inline one, and has no Apple entry', () => {
    const html = readFileSync(resolve(ROOT, 'portals/cgm/index.html'), 'utf8');
    const inline = /WEAK = \/(.*?)\/i[,;]/.exec(html)![1];
    assert.equal(inline, WEAK_GPU_RE.source.replace(/\\\//g, '/'));
    for (const r of APPLE) assert.ok(!WEAK_GPU_RE.test(r), r);
  });
});

describe('handheld detection', () => {
  const mac = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)';
  it('a Mac with a mouse is a desktop, an iPad that reports a Mac is not, a narrow window is irrelevant', () => {
    assert.equal(isHandheld({ ua: mac, maxTouchPoints: 0 }), false);
    assert.equal(isHandheld({ ua: mac, maxTouchPoints: 5 }), true);
    assert.equal(isHandheld({ ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)' }), true);
    assert.equal(isHandheld({ ua: mac, coarse: true, anyFine: true }), false);
    assert.equal(isHandheldClient({ userAgent: mac, maxTouchPoints: 0 }), false);
    assert.equal(isHandheldClient({ userAgent: mac, maxTouchPoints: 5 }), true);
  });
});

describe('host governor', () => {
  it('Apple silicon on a desktop is the desktop tier at 60 fps', () => {
    for (const rendererString of APPLE) {
      const c = classifyDeviceTier({ rendererString, hardwareConcurrency: 8, deviceMemoryGb: 8 });
      assert.equal(c.deviceTier, 'webgl2-desktop', rendererString);
      assert.equal(c.profile.initialFpsTier, 60);
    }
    assert.equal(classifyDeviceTier({ rendererString: 'Apple GPU', isMobile: true, hardwareConcurrency: 6, deviceMemoryGb: 4 }).deviceTier, 'low-power');
  });
  it('Full never takes the integrated tier, Low power always takes the low-power tier', () => {
    const intel = { rendererString: 'Intel(R) UHD Graphics 620', hardwareConcurrency: 4, deviceMemoryGb: 8 };
    assert.equal(classifyDeviceTier(intel).deviceTier, 'webgl2-integrated');
    assert.equal(classifyDeviceTier({ ...intel, renderQuality: 'full' }).deviceTier, 'webgl2-desktop');
    assert.equal(classifyDeviceTier({ ...intel, renderQuality: 'low-power' }).deviceTier, 'low-power');
    assert.equal(classifyDeviceTier({ rendererString: 'SwiftShader', renderQuality: 'full' }).deviceTier, 'low-power', 'software GL stays low');
  });
  it('30 to 60 fps upgrade happens on a 60 Hz display (frames never faster than 16.7 ms)', () => {
    const g = new AdaptiveFpsGovernor({ rendererString: 'Intel(R) UHD Graphics 620', hardwareConcurrency: 4 }, { cooldownSamples: 0 });
    assert.equal(g.getDirective().targetFps, 30);
    for (let i = 0; i < 80; i++) g.recordFrame(16.7);
    assert.equal(g.getDirective().targetFps, 60);
  });
  it('and a GPU that really needs 25 ms frames does not upgrade', () => {
    const g = new AdaptiveFpsGovernor({ rendererString: 'Intel(R) UHD Graphics 620', hardwareConcurrency: 4 }, { cooldownSamples: 0 });
    for (let i = 0; i < 80; i++) g.recordFrame(25);
    assert.equal(g.getDirective().targetFps, 30);
  });
});

describe('Render quality setting', () => {
  it('is saved with the display settings and unknown values are dropped', () => {
    assert.equal(sanitizeDisplayPrefs({ v: 1, host: { renderQuality: 'low-power' } }).renderQuality, 'low-power');
    assert.equal(sanitizeDisplayPrefs({ v: 1, host: { renderQuality: 'ultra' } }).renderQuality, undefined);
    const store = { getItem: () => JSON.stringify({ v: 1, host: { renderQuality: 'full' } }) };
    assert.equal(storedRenderQuality(store), 'full');
    assert.equal(storedRenderQuality({ getItem: () => null }), null);
  });
  it('viewer3d: Full and Low power decide the profile before any tier or sticky flag, and Full never writes lite', () => {
    const src = readFileSync(resolve(ROOT, 'portals/cgm/js/viewer3d.js'), 'utf8');
    const fn = src.slice(src.indexOf('const isMobile = () => {'), src.indexOf('const reduced = ()'));
    assert.ok(fn.indexOf('RQ === "full"') > 0 && fn.indexOf('RQ === "full"') < fn.indexOf('pageTier()'), 'RQ check precedes the tier');
    assert.ok(fn.indexOf('RQ === "full"') < fn.indexOf('recentLoss()'), 'RQ check precedes the sticky flag');
    assert.match(src, /const RQ = urlTier\(\) \? "auto" : renderQualityMode\(\)/, 'an explicit ?tier= beats the Render quality');
    assert.match(src, /nLost >= 2 && RQ !== "full"\) try \{ sessionStorage\.setItem\(LITE_KEY/);
    assert.match(src, /RQ === "full" \? 2\.0 : mobile \? 1\.0 : 2\.0/, 'settled pixel ratio up to 2 on Full');
  });
  it('vizload names the decode path of every cube: gz, worker GL, main-thread GL, 2D canvas inexact', () => {
    const v = readFileSync(resolve(ROOT, 'portals/shared/js/vizload.js'), 'utf8');
    assert.match(v, /decodePath: `webp-\$\{r\.worker \? "worker" : "main"\}-\$\{r\.gl \? "gl" : "2d"\}`/);
    assert.match(v, /decodePath: "gz"/);
    assert.match(v, /decodePath: "canvas2d-inexact"/);
    assert.match(readFileSync(resolve(ROOT, 'portals/shared/js/decode_worker.js'), 'utf8'), /postMessage\(\{id, raw: raw\.buffer, sha, gl\}/);
  });
  it('the 4 portal pages carry the same tier-gate rules', () => {
    for (const s of ['cgm', 'icm', 'igm', 'ism']) {
      const h = readFileSync(resolve(ROOT, `portals/${s}/index.html`), 'utf8');
      assert.ok(!/WEAK = \/[^/]*apple gpu/i.test(h), s);
      assert.match(h, /s\.quality === "full"\) return \["high"/);
    }
  });
});

describe('render info', () => {
  const host = { quality: 'full', tier: 'webgl2-desktop', targetFps: 60, dpr: 2 };
  const info = {
    mode: 'full', tier: 'high', pr: 2, canvas: [2880, 1800] as [number, number], governor: { name: '60fps-crisp', moving: false }, spv: { exact: 1, moving: 0.65 },
    bound: { gas: ['L0', 'L1'], stars: ['S0'] }, decode: { 'stars||S0': 'webp-main-gl', 'gas|HI|L0': 'gz', 'gas|HI|L1': 'canvas2d-inexact' }, inexact: 1,
    gl: { renderer: 'ANGLE (Apple, ANGLE Metal Renderer: Apple M3)', vendor: 'Google Inc. (Apple)', unmasked: true, version: 'WebGL 2.0', max3d: 2048 },
    offscreen: { canvas: true, webgl2: true, workerWebgl2: false }, premultiply: { gl: true, canvas2d: false },
  };
  it('lists every field the owner pastes back', () => {
    const t = renderInfoLines(host, info).join('\n');
    for (const want of ['Render quality: full', 'Device tier: webgl2-desktop', 'GL renderer: ANGLE (Apple, ANGLE Metal Renderer: Apple M3)', 'GL vendor: Google Inc. (Apple)',
      'max 3D texture 2048', 'Device pixel ratio: 2', 'canvas 2880 by 1800', 'settled 1, moving 0.65', 'Bound gas levels: L0 L1', 'Bound star levels: S0', 'Governor: 60fps-crisp, settled',
      'Decode stars S0: webp via main-thread GL', 'Decode gas HI L0: gz exact', 'Decode gas HI L1: 2D canvas inexact', 'Inexact decodes: 1',
      'OffscreenCanvas: yes, WebGL2 on main yes, in worker no', 'GL RGB kept, 2D canvas RGB lost']) assert.ok(t.includes(want), want);
    for (const l of t.split('\n')) assert.ok(!/[|\u00b7\u2022]/.test(l), `no separators: ${l}`);
    assert.equal(Object.keys(DECODE_LABELS).length, 7);
  });
  it('says so when the 3D view has not answered', () => {
    assert.match(renderInfoLines(host, null).join('\n'), /3D view: not open/);
  });
  it('Copy Diagnostics carries the lines', () => {
    const d: Diagnostics = { version: '1', engine: 'desktop', os: 'macOS', browser: 'Safari 17', scale: 'CGM', suite: 'TNG50', objectId: '1', view: 'v', render: renderInfoLines(host, info) };
    const t = diagnosticsLines(d).join('\n');
    assert.match(t, /GL renderer: ANGLE/);
    assert.match(t, /Decode stars S0/);
  });
  it('the alpha 0 self-test reads RGB survival from the first pixel', () => {
    assert.equal(rgbSurvived(new Uint8Array([200, 100, 50, 0, 10, 20, 30, 255])), true);
    assert.equal(rgbSurvived(new Uint8Array([0, 0, 0, 0, 10, 20, 30, 255])), false);
    assert.equal(rgbSurvived(null), null);
    const bytes = Buffer.from(PREMUL_WEBP, 'base64');
    assert.equal(bytes.subarray(0, 4).toString(), 'RIFF');
    assert.equal(bytes.subarray(8, 12).toString(), 'WEBP');
  });
});
