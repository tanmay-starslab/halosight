import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { onUpdateStatus, publishUpdateStatus, requestUpdateCheck, setManualUpdateCheck } from '../updateBus';

describe('updateBus', () => {
  beforeEach(() => {
    setManualUpdateCheck(null);
  });

  afterEach(() => {
    setManualUpdateCheck(null);
  });

  it('invokes registered handler immediately on requestUpdateCheck', () => {
    let calls = 0;
    setManualUpdateCheck(() => {
      calls += 1;
    });
    requestUpdateCheck();
    requestUpdateCheck();
    assert.equal(calls, 2);
  });

  it('queues a pending check before registration and flushes exactly once when mounted', () => {
    let calls = 0;
    requestUpdateCheck();
    requestUpdateCheck();
    setManualUpdateCheck(() => {
      calls += 1;
    });
    assert.equal(calls, 1);

    // Replacing handler does not replay an already flushed pending request
    let secondCalls = 0;
    setManualUpdateCheck(() => {
      secondCalls += 1;
    });
    assert.equal(secondCalls, 0);
    requestUpdateCheck();
    assert.equal(calls, 1);
    assert.equal(secondCalls, 1);
  });

  it('isolates errors thrown by handlers during request and pending flush', () => {
    let attempts = 0;
    setManualUpdateCheck(() => {
      attempts += 1;
      throw new Error('boom on emit');
    });
    assert.doesNotThrow(() => requestUpdateCheck());
    assert.equal(attempts, 1);
    // Handler stays registered after isolated failure
    assert.doesNotThrow(() => requestUpdateCheck());
    assert.equal(attempts, 2);

    // Pending flush error is also isolated and clears pending flag
    setManualUpdateCheck(null);
    requestUpdateCheck();
    let flushAttempts = 0;
    assert.doesNotThrow(() =>
      setManualUpdateCheck(() => {
        flushAttempts += 1;
        throw new Error('boom on flush');
      }),
    );
    assert.equal(flushAttempts, 1);

    // Next registration must not re-fire the already consumed pending check
    let nextCalls = 0;
    setManualUpdateCheck(() => {
      nextCalls += 1;
    });
    assert.equal(nextCalls, 0);
  });

  it('handles unsubscribe-during-emit and handler replacement during emit safely', () => {
    let calls = 0;
    setManualUpdateCheck(() => {
      calls += 1;
      setManualUpdateCheck(null);
    });
    assert.doesNotThrow(() => requestUpdateCheck());
    assert.equal(calls, 1);

    // Subsequent check queues as pending because handler unsubscribed itself
    requestUpdateCheck();
    let replacementCalls = 0;
    setManualUpdateCheck(() => {
      replacementCalls += 1;
      setManualUpdateCheck(null);
    });
    assert.equal(replacementCalls, 1);

    // Replacing handler during emit keeps the new handler active without double-firing
    let first = 0;
    let second = 0;
    setManualUpdateCheck(() => {
      first += 1;
      setManualUpdateCheck(() => {
        second += 1;
      });
    });
    requestUpdateCheck();
    assert.equal(first, 1);
    assert.equal(second, 0);
    requestUpdateCheck();
    assert.equal(first, 1);
    assert.equal(second, 1);
  });

  it('allows a handler to unsubscribe and re-queue for the next mount during emit', () => {
    let nextCalls = 0;
    setManualUpdateCheck(() => {
      setManualUpdateCheck(null);
      requestUpdateCheck();
    });
    requestUpdateCheck();
    setManualUpdateCheck(() => {
      nextCalls += 1;
    });
    assert.equal(nextCalls, 1);
  });

  it('clears pending state on disposal and ignores invalid non-function handlers', () => {
    requestUpdateCheck();
    // Explicit disposal before mount clears stale pending request
    setManualUpdateCheck(null);
    let lateCalls = 0;
    setManualUpdateCheck(() => {
      lateCalls += 1;
    });
    assert.equal(lateCalls, 0);

    // Runtime non-function clears queued pending state and active handler safely
    requestUpdateCheck();
    setManualUpdateCheck('not-a-fn' as unknown as (() => void));
    let afterInvalidCalls = 0;
    setManualUpdateCheck(() => {
      afterInvalidCalls += 1;
    });
    assert.equal(afterInvalidCalls, 0);

    setManualUpdateCheck('not-a-fn' as unknown as (() => void));
    assert.doesNotThrow(() => requestUpdateCheck());
  });

  it('a queued check opens the popover if any caller asked for it', () => {
    const got: boolean[] = [];
    const flush = () => {
      setManualUpdateCheck((quiet) => void got.push(quiet));
      setManualUpdateCheck(null);
    };
    requestUpdateCheck(true);
    flush();
    requestUpdateCheck(true);
    requestUpdateCheck();
    requestUpdateCheck(true);
    flush();
    assert.deepEqual(got, [true, false]);
  });

  it('status: replays the current value, skips repeats, isolates a throwing listener, unsubscribes', () => {
    const seen: string[] = [];
    const offBad = onUpdateStatus(() => {
      throw new Error('boom');
    });
    const off = onUpdateStatus((s) => void seen.push(s.label));
    publishUpdateStatus({ label: 'Checking', version: null });
    publishUpdateStatus({ label: 'Checking', version: null });
    off();
    publishUpdateStatus({ label: '', version: null });
    offBad();
    assert.deepEqual(seen, ['', 'Checking']);
  });
});
