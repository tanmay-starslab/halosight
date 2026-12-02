import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { NavigationHistory } from '../history';

describe('state/history NavigationHistory', () => {
  it('pushes entries, deduplicates consecutive identical locations, and navigates back/forward', () => {
    const h = new NavigationHistory(10);
    assert.equal(h.size(), 0);
    assert.equal(h.current(), null);
    assert.equal(h.canBack(), false);
    assert.equal(h.canForward(), false);
    assert.equal(h.back(), null);
    assert.equal(h.forward(), null);

    h.push({ scale: 'CGM', galaxyId: 'g1', sightlineIdx: 0, label: 'G1' });
    // Consecutive duplicate is ignored
    h.push({ scale: 'CGM', galaxyId: 'g1', sightlineIdx: 0, label: 'G1 dup' });
    assert.equal(h.size(), 1);
    assert.equal(h.current()?.label, 'G1');

    // Non-finite sightlineIdx is normalized to undefined
    h.push({ scale: 'CGM', galaxyId: 'g2', sightlineIdx: Number.NaN });
    assert.equal(h.size(), 2);
    assert.equal(h.current()?.sightlineIdx, undefined);
    // Consecutive push with undefined sightlineIdx deduplicates against NaN-normalized entry
    h.push({ scale: 'CGM', galaxyId: 'g2' });
    assert.equal(h.size(), 2);

    h.push({ scale: 'ICM', galaxyId: 'c1', sightlineIdx: 3 });
    assert.equal(h.size(), 3);
    assert.equal(h.canBack(), true);
    assert.equal(h.canForward(), false);
    assert.equal(h.peekBack()?.galaxyId, 'g2');
    assert.equal(h.peekForward(), null);

    const b1 = h.back();
    assert.equal(b1?.galaxyId, 'g2');
    assert.equal(h.canForward(), true);
    assert.equal(h.peekForward()?.galaxyId, 'c1');

    const f1 = h.forward();
    assert.equal(f1?.galaxyId, 'c1');
    assert.equal(h.canForward(), false);
  });

  it('truncates forward branch when pushing after going back and enforces maxDepth', () => {
    const h = new NavigationHistory(3);
    h.push({ scale: 'ISM', galaxyId: 'a' });
    h.push({ scale: 'CGM', galaxyId: 'b' });
    h.push({ scale: 'ICM', galaxyId: 'c' });
    assert.equal(h.size(), 3);

    h.back();
    assert.equal(h.current()?.galaxyId, 'b');

    // Pushing truncates 'c'
    h.push({ scale: 'IGM', galaxyId: 'd' });
    assert.equal(h.size(), 3);
    assert.equal(h.canForward(), false);
    assert.equal(h.current()?.galaxyId, 'd');

    // Overflow trims oldest entry ('a')
    h.push({ scale: 'CGM', galaxyId: 'e' });
    assert.equal(h.size(), 3);
    assert.equal(h.back()?.galaxyId, 'd');
    assert.equal(h.back()?.galaxyId, 'b');
    assert.equal(h.canBack(), false);
  });

  it('suppresses recording inside runWithoutRecording and isolates subscriber errors', async () => {
    const h = new NavigationHistory(5);
    let calls = 0;
    const unsub1 = h.subscribe(() => {
      calls += 1;
    });
    const unsub2 = h.subscribe(() => {
      throw new Error('boom');
    });

    try {
      h.push({ scale: 'CGM', galaxyId: 'g1' });
      assert.equal(calls, 1);

      const ret = await h.runWithoutRecording(async () => {
        assert.equal(h.isNavigating(), true);
        h.push({ scale: 'ICM', galaxyId: 'g2' });
        return 'ok';
      });
      assert.equal(ret, 'ok');
      assert.equal(h.isNavigating(), false);
      assert.equal(h.size(), 1);
      assert.equal(calls, 1);

      // Clear notifies once; second clear is a no-op
      h.clear();
      assert.equal(h.size(), 0);
      assert.equal(calls, 2);
      h.clear();
      assert.equal(calls, 2);
    } finally {
      unsub1();
      unsub2();
    }
  });
});
