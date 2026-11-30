import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { queuedJobLabel } from '../remoteQueue';

describe('queuedJobLabel', () => {
  it('shows the scheduler state while a batch job queues', () => {
    assert.equal(
      queuedJobLabel({ state: 'connecting', job_id: '9876543', job_state: 'PENDING' }),
      'Job 9876543 queued',
    );
    assert.equal(queuedJobLabel({ state: 'connecting', job_id: '123', job_state: 'Q' }), 'Job 123 queued');
    assert.equal(queuedJobLabel({ state: 'connecting', job_id: '123', job_state: 'PEND' }), 'Job 123 queued');
    assert.equal(queuedJobLabel({ state: 'connecting', job_id: '7', job_state: 'RUNNING' }), 'Job 7 starting');
    assert.equal(queuedJobLabel({ state: 'connecting', job_id: '7', job_state: 'R' }), 'Job 7 starting');
    assert.equal(queuedJobLabel({ state: 'connecting', job_id: '42' }), 'Job 42 submitted');
  });

  it('is null when nothing is queued', () => {
    assert.equal(queuedJobLabel(null), null);
    assert.equal(queuedJobLabel({ state: 'connected', job_id: '42' }), null);
    assert.equal(queuedJobLabel({ state: 'connecting', job_id: null }), null);
  });
});
