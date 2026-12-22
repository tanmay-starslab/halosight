import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';

import {
  gpuTierText,
  resetGpuTierInfo,
  setGovernorSource,
  setGpuTierInfo,
  setWebGpuInfo,
  webGpuText,
} from '../gpuTierInfo';

afterEach(() => {
  resetGpuTierInfo();
});

describe('gpuTierInfo', () => {
  it('works cleanly when browser, WebGL, and WebGPU globals are absent (SSR/headless)', () => {
    const g = globalThis as Record<string, unknown>;
    const keys = [
      'window',
      'document',
      'navigator',
      'devicePixelRatio',
      'WebGLRenderingContext',
      'WebGL2RenderingContext',
      'GPU',
    ];
    const saved = new Map<string, { had: boolean; val: unknown }>();
    for (const k of keys) {
      saved.set(k, { had: k in g, val: g[k] });
      delete g[k];
    }
    try {
      assert.equal(gpuTierText(), undefined);
      setGpuTierInfo({
        tier: 'mid',
        why: 'headless fallback',
        renderer: 'SwiftShader',
        dpr: 1.5,
      });
      assert.equal(
        gpuTierText(),
        'mid (headless fallback); GPU "SwiftShader"; pixel ratio 1.5',
      );
      resetGpuTierInfo();
      assert.equal(gpuTierText(), undefined);
    } finally {
      for (const [k, rec] of saved.entries()) {
        if (rec.had) g[k] = rec.val;
        else delete g[k];
      }
    }
  });

  it('rejects null, undefined, arrays, primitives, and invalid tier strings without throwing', () => {
    const badMessages: unknown[] = [
      null,
      undefined,
      'high',
      42,
      true,
      [],
      Object.create(null),
      {},
      { tier: '' },
      { tier: '   ' },
      { tier: 'ultra' },
      { tier: 'HIGH' },
      { tier: 'Mid' },
      { tier: 'high\u0000' },
      { tier: 'high extra' },
      { tier: 'high     extra' },
      { tier: 123 },
      { tier: Symbol('high') },
    ];
    for (let i = 0; i < badMessages.length; i += 1) {
      setGpuTierInfo(badMessages[i] as Record<string, unknown>);
      assert.equal(gpuTierText(), undefined, `Expected rejection for case #${i}`);
    }
  });

  it('accepts padded valid tiers and sanitizes/caps why and renderer strings', () => {
    setGpuTierInfo({
      tier: '  high  ',
      why: `  Mac\n\twith\u0000Apple\x1bGPU  ${'x'.repeat(200)}`,
      renderer: `  Apple\r\nGPU  ${'r'.repeat(200)}`,
      dpr: 2,
    });
    const text = gpuTierText();
    assert.ok(text);
    assert.match(text, /^high \(/);
    for (let i = 0; i < text.length; i += 1) {
      const code = text.charCodeAt(i);
      assert.ok(code >= 0x20 && code !== 0x7f, `Unexpected control character code ${code}`);
    }

    const whyMatch = /^high \(([^)]*)\); GPU "([^"]*)"; pixel ratio 2$/.exec(text);
    assert.ok(whyMatch, `Unexpected format: ${text}`);
    assert.equal(whyMatch[1].length, 80);
    assert.equal(whyMatch[2].length, 120);

    // Surrogate pair sitting at max boundary (80 / 120) must not leave a lone high surrogate.
    setGpuTierInfo({
      tier: 'mid',
      why: 'w'.repeat(79) + '😀',
      renderer: 'r'.repeat(119) + '😀',
      dpr: 1,
    });
    const surrogateText = gpuTierText();
    assert.ok(surrogateText);
    assert.equal(surrogateText, `mid (${'w'.repeat(79)}); GPU "${'r'.repeat(119)}"; pixel ratio 1`);
  });

  it('normalizes invalid or out-of-bounds dpr values to 1 without throwing', () => {
    const badDprs: unknown[] = [
      undefined,
      null,
      0,
      -2,
      0.01,
      16.01,
      1e308,
      NaN,
      Infinity,
      -Infinity,
      '',
      '   ',
      'abc',
      '99',
      '0x2',
      '0b10',
      '0o7',
      '0x0' + '0'.repeat(40),
      true,
      false,
      {},
      Object.create(null),
      Symbol('dpr'),
    ];
    for (let i = 0; i < badDprs.length; i += 1) {
      setGpuTierInfo({ tier: 'low', dpr: badDprs[i] });
      assert.equal(
        gpuTierText(),
        'low (no reason given); GPU "unknown"; pixel ratio 1',
        `Unexpected fallback for badDprs[${i}]`,
      );
    }

    setGpuTierInfo({ tier: 'low', dpr: '2.5' });
    assert.equal(gpuTierText(), 'low (no reason given); GPU "unknown"; pixel ratio 2.5');
    setGpuTierInfo({ tier: 'low', dpr: 0.25 });
    assert.equal(gpuTierText(), 'low (no reason given); GPU "unknown"; pixel ratio 0.25');
    setGpuTierInfo({ tier: 'low', dpr: 16 });
    assert.equal(gpuTierText(), 'low (no reason given); GPU "unknown"; pixel ratio 16');
  });

  it('maintains clean cache isolation across valid, invalid, mutated, and reset calls', () => {
    const msg: Record<string, unknown> = {
      tier: 'high',
      why: 'Mac Apple GPU',
      renderer: 'Apple M3',
      dpr: 2,
    };
    setGpuTierInfo(msg);
    msg.tier = 'low';
    msg.why = 'mutated';
    msg.renderer = 'mutated';
    msg.dpr = 4;
    assert.equal(gpuTierText(), 'high (Mac Apple GPU); GPU "Apple M3"; pixel ratio 2');

    // Invalid updates must not corrupt existing cached entry.
    setGpuTierInfo({ tier: 'banana', why: 'bad', renderer: 'bad', dpr: 3 });
    setGpuTierInfo(null as unknown as Record<string, unknown>);
    assert.equal(gpuTierText(), 'high (Mac Apple GPU); GPU "Apple M3"; pixel ratio 2');

    // Subsequent valid update replaces all fields with no stale carryover.
    setGpuTierInfo({ tier: 'mid' });
    assert.equal(gpuTierText(), 'mid (no reason given); GPU "unknown"; pixel ratio 1');

    resetGpuTierInfo();
    resetGpuTierInfo();
    assert.equal(gpuTierText(), undefined);
  });

  it('handles oversized why/renderer strings quickly without hanging', () => {
    const t0 = performance.now();
    setGpuTierInfo({
      tier: 'high',
      why: ' '.repeat(50_000) + 'Reason ' + 'a'.repeat(50_000),
      renderer: 'b'.repeat(100_000),
      dpr: 2,
    });
    const elapsedMs = performance.now() - t0;
    assert.ok(elapsedMs < 200, `Expected fast execution, took ${elapsedMs.toFixed(1)}ms`);
    assert.match(gpuTierText() ?? '', /^high \(Reason a+\); GPU "b+"; pixel ratio 2$/);
  });
});

describe('webGpuText', () => {
  const hardware = { api: true, secureContext: true, adapter: 'apple metal-3', fallback: false, overlay: 'off' };

  it('says nothing until the 3D frame has reported, and ignores a malformed report', () => {
    assert.equal(webGpuText(), undefined);
    for (const bad of [null, [], 'x', {}, { api: 'yes' }]) setWebGpuInfo(bad as unknown as Record<string, unknown>);
    assert.equal(webGpuText(), undefined);
  });

  it('prints adapter, fallback flag, overlay and the live governor choice on one line', () => {
    let backend = 'webgpu';
    setGovernorSource(() => ({ deviceTier: 'webgpu-high', backend }));
    setWebGpuInfo(hardware);
    assert.equal(webGpuText(), 'api yes; adapter apple metal-3; fallback adapter no; overlay off; governor webgpu-high/webgpu');
    backend = 'webgl2';
    setWebGpuInfo({ ...hardware, adapter: 'google\nswiftshader', fallback: true, overlay: 'lost' });
    assert.equal(webGpuText(), 'api yes; adapter google swiftshader; fallback adapter yes; overlay lost; governor webgpu-high/webgl2');
  });

  it('separates a missing API, an insecure page and a missing adapter', () => {
    setWebGpuInfo({ api: false, secureContext: true, overlay: 'off' });
    assert.equal(webGpuText(), 'api no; overlay off');
    setWebGpuInfo({ api: false, secureContext: false, overlay: 'junk' });
    assert.equal(webGpuText(), 'api no (not a secure context); overlay off');
    setWebGpuInfo({ ...hardware, adapter: null });
    assert.equal(webGpuText(), 'api yes; adapter none; fallback adapter no; overlay off');
  });
});
