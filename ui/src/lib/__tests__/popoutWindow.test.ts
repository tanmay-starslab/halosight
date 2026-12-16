import assert from 'node:assert/strict';
import { describe, it } from 'node:test';


import { popoutFeatures, computePopoutRect, popoutKind, popoutShare, type Area } from '../popoutWindow';

const pick = (r: object, want: Record<string, number>) =>
  Object.fromEntries(Object.keys(want).map((k) => [k, (r as Record<string, number>)[k]]));
const area = (width: number, height: number, left = 0, top = 0): Area => ({ left, top, width, height });

describe('popout size policy', () => {
  it('scales with the monitor', () => {
    const r = computePopoutRect('cloudy', area(1920, 1040));
    assert.deepEqual([r.width, r.height], [1344, 832]);
    const k = computePopoutRect('cloudy', area(3840, 2100));
    assert.deepEqual([k.width, k.height], [2688, 1680]);
  });
  it('small laptops get the floor, then the work area', () => {
    const a = computePopoutRect('cloudy', area(1440, 860));
    assert.deepEqual([a.width, a.height], [1100, 760]);
    const b = computePopoutRect('cloudy', area(1280, 680));
    assert.deepEqual([b.width, b.height, b.left, b.top], [1100, 680, 90, 0]);
  });
  it('wide labs are wider than the default', () => {
    assert.ok(computePopoutRect('vpfit', area(1920, 1040)).width > computePopoutRect('cloudy', area(1920, 1040)).width);
    assert.equal(popoutShare('spectra').w, 0.85);
  });
  it('ultra-wide keeps a sane aspect and centres', () => {
    const r = computePopoutRect('cloudy', area(5120, 1400));
    assert.deepEqual([r.width, r.height, r.left], [3584, 1120, 768]);
  });
  it('second monitor: stays on the opener monitor, centred over the opener', () => {
    const m2 = area(2560, 1400, 1920, 0);
    const r = computePopoutRect('cloudy', m2, { left: 4000, top: 100, width: 1200, height: 800 });
    assert.ok(r.left >= 1920);
    assert.ok(r.left + r.width <= 4480);
  });
  it('a remembered size wins, within the floor and the work area', () => {
    const a = area(1920, 1040);
    assert.deepEqual(pick(computePopoutRect('cloudy', a, undefined, { w: 900, h: 600 }), { width: 900, height: 600 }), { width: 900, height: 600 });
    assert.deepEqual(pick(computePopoutRect('cloudy', a, undefined, { w: 300, h: 200 }), { width: 720, height: 520 }), { width: 720, height: 520 });
    assert.deepEqual(pick(computePopoutRect('cloudy', a, undefined, { w: 9000, h: 9000 }), { width: 1920, height: 1040 }), { width: 1920, height: 1040 });
    // saved on a larger monitor, now on a laptop: left/top stay on screen
    const r = computePopoutRect('cloudy', area(1280, 680), undefined, { w: 2500, h: 1300 });
    assert.ok(r.left >= 0);
    assert.ok(r.left + r.width <= 1280);
  });
  it('ignores non-finite saved sizes', () => {
    assert.equal(computePopoutRect('cloudy', area(1920, 1040), undefined, { w: NaN, h: 5 }).width, 1344);
  });
  it('derives the kind from the url', () => {
    assert.equal(popoutKind('http://x/?toolkit=Vpfit&popout=1'), 'vpfit');
    assert.equal(popoutKind('http://x/?workspace=spectra'), 'spectra');
    assert.equal(popoutKind('http://x/docs/?desktop=1'), 'docs');
    assert.equal(popoutKind('http://x/'), 'default');
  });
  it('keeps the window handle only when asked', () => {
    assert.ok(popoutFeatures('cloudy').includes('noopener'));
    assert.ok(!popoutFeatures('cloudy', true).includes('noopener'));
  });
});
