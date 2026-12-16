import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { AdaptiveFpsGovernor, classifyDeviceTier } from '../lib/adaptiveFpsGovernor.ts';

const desktop = { hasWebGpu: false, hardwareConcurrency: 10, deviceMemoryGb: 16 };
const tier = (rendererString: string, isMobile = false) => classifyDeviceTier({ ...desktop, rendererString, isMobile }).deviceTier;

describe('governor device class: Apple silicon is a desktop', () => {
  for (const r of [
    'ANGLE (Apple, ANGLE Metal Renderer: Apple M3, Unspecified Version)',
    'Apple M1 Pro',
    'Apple M2 Max',
    'Apple M1',
    'Apple GPU',
  ]) {
    test(`${r} on a Mac is webgl2-desktop`, () => assert.equal(tier(r), 'webgl2-desktop'));
  }
  test('Apple GPU on a phone or tablet user agent stays integrated', () => assert.equal(tier('Apple GPU', true), 'webgl2-integrated'));
  test('other GPU classes are unchanged', () => {
    assert.equal(tier('Intel(R) UHD Graphics 630'), 'webgl2-integrated');
    assert.equal(tier('NVIDIA GeForce RTX 4080'), 'webgl2-desktop');
    assert.equal(tier('Google SwiftShader'), 'low-power');
  });
});

describe('governor upgrade rule on a 60 Hz display', () => {
  const at30 = () => {
    const g = new AdaptiveFpsGovernor({ ...desktop, rendererString: 'NVIDIA GeForce RTX 4080' });
    for (let i = 0; i < 60 && g.getDirective().targetFps !== 30; i++) g.recordFrame(25);
    assert.equal(g.getDirective().targetFps, 30);
    return g;
  };
  test('steady 16.7 ms frames upgrade 30 to 60', () => {
    const g = at30();
    for (let i = 0; i < 80; i++) g.recordFrame(16.7);
    assert.equal(g.getDirective().targetFps, 60);
  });
  test('18 ms frames (more than 5 percent over budget) do not upgrade', () => {
    const g = at30();
    for (let i = 0; i < 80; i++) g.recordFrame(18);
    assert.equal(g.getDirective().targetFps, 30);
  });
});
