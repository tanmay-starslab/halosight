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

  it('normalizes invalid maxDepth values and enforces hard depth cap', () => {
    const zero = new NavigationHistory(0);
    zero.push({ scale: 'ISM', galaxyId: 'a' });
    zero.push({ scale: 'CGM', galaxyId: 'b' });
    assert.equal(zero.size(), 1);
    assert.equal(zero.current()?.galaxyId, 'b');
    assert.equal(zero.canBack(), false);
    assert.equal(zero.canForward(), false);
    assert.equal(zero.back(), null);
    assert.equal(zero.forward(), null);

    const neg = new NavigationHistory(-5);
    neg.push({ scale: 'ISM', galaxyId: 'a' });
    neg.push({ scale: 'CGM', galaxyId: 'b' });
    assert.equal(neg.size(), 1);

    const frac = new NavigationHistory(2.9);
    frac.push({ scale: 'ISM', galaxyId: 'a' });
    frac.push({ scale: 'CGM', galaxyId: 'b' });
    frac.push({ scale: 'ICM', galaxyId: 'c' });
    assert.equal(frac.size(), 2);

    for (const badDepth of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const h = new NavigationHistory(badDepth);
      for (let i = 0; i < 60; i += 1) {
        h.push({ scale: 'CGM', galaxyId: `g-${i}` });
      }
      assert.equal(h.size(), 50);
    }

    const huge = new NavigationHistory(100_000);
    for (let i = 0; i < 10_005; i += 1) {
      huge.push({ scale: 'CGM', galaxyId: `h-${i}` });
    }
    assert.equal(huge.size(), 10_000);
  });

  it('returns immutable snapshots, normalizes -0 sightlineIdx, and ignores malformed push inputs', () => {
    const h = new NavigationHistory(5);
    const input = { scale: 'CGM' as const, galaxyId: 'g1', sightlineIdx: -0, label: 'orig' };
    h.push(input);
    input.galaxyId = 'mutated';
    input.label = 'mutated';

    assert.equal(h.current()?.galaxyId, 'g1');
    assert.equal(h.current()?.label, 'orig');
    assert.equal(Object.is(h.current()?.sightlineIdx, 0), true);

    const cur = h.current()!;
    cur.galaxyId = 'corrupted';
    cur.label = 'corrupted';
    assert.equal(h.current()?.galaxyId, 'g1');
    assert.equal(h.current()?.label, 'orig');

    h.push({ scale: 'ICM', galaxyId: 'c1', sightlineIdx: 2 });
    const pb = h.peekBack()!;
    pb.galaxyId = 'corrupted-peek-back';
    assert.equal(h.peekBack()?.galaxyId, 'g1');

    const b = h.back()!;
    b.galaxyId = 'corrupted-back';
    assert.equal(h.current()?.galaxyId, 'g1');

    const pf = h.peekForward()!;
    pf.galaxyId = 'corrupted-peek-forward';
    assert.equal(h.peekForward()?.galaxyId, 'c1');

    const f = h.forward()!;
    f.galaxyId = 'corrupted-forward';
    assert.equal(h.current()?.galaxyId, 'c1');

    h.push(null as unknown as { scale: 'CGM'; galaxyId: string });
    assert.equal(h.size(), 2);
  });

  it('handles unsubscribe-during-emit, subscribe-during-emit, and nested runWithoutRecording rejections', async () => {
    const h = new NavigationHistory(5);
    const seen: string[] = [];
    let unsubB = () => {};
    let addedC = false;

    const unsubA = h.subscribe(() => {
      seen.push('A');
      unsubB();
      if (!addedC) {
        addedC = true;
        h.subscribe(() => {
          seen.push('C');
        });
      }
    });
    unsubB = h.subscribe(() => {
      seen.push('B');
    });

    try {
      h.push({ scale: 'CGM', galaxyId: 'g1' });
      assert.deepEqual(seen, ['A']);

      h.push({ scale: 'ICM', galaxyId: 'g2' });
      assert.deepEqual(seen, ['A', 'A', 'C']);

      await assert.rejects(
        h.runWithoutRecording(async () => {
          assert.equal(h.isNavigating(), true);
          await h.runWithoutRecording(() => {
            assert.equal(h.isNavigating(), true);
            h.push({ scale: 'IGM', galaxyId: 'ignored' });
          });
          assert.equal(h.isNavigating(), true);
          throw new Error('outer failure');
        }),
        /outer failure/,
      );
      assert.equal(h.isNavigating(), false);
      assert.equal(h.size(), 2);
    } finally {
      unsubA();
      unsubB();
    }
  });
});
