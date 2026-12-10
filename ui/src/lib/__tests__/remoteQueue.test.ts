import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  parseSlurmGpuTypeFromGres,
  queuedJobLabel,
  resolveRemoteDisplayTarget,
  validateRemoteResources,
} from '../remoteQueue';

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

describe('validateRemoteResources', () => {
  it('accepts valid cores, memory, partition, walltime, and remote_snapshot', () => {
    assert.equal(
      validateRemoteResources({
        cpus: 16,
        ram_gb: 64,
        gpus: 1,
        partition: 'publicgpu',
        walltime: '02:00:00',
        remote_snapshot: '/scratch/user/tng50/snap_099.hdf5',
      }),
      null,
    );
    assert.equal(
      validateRemoteResources({
        cpus: 1,
        ram_gb: 4,
        walltime: '00:30:00',
        remote_snapshot: 'tng50_halo_mw',
      }),
      null,
    );
  });

  it('rejects out-of-bounds resource counts and bad walltime', () => {
    assert.ok(validateRemoteResources({ cpus: 0, ram_gb: 32, walltime: '02:00:00' }));
    assert.ok(validateRemoteResources({ cpus: 2048, ram_gb: 32, walltime: '02:00:00' }));
    assert.ok(validateRemoteResources({ cpus: 8, ram_gb: 0, walltime: '02:00:00' }));
    assert.ok(validateRemoteResources({ cpus: 8, ram_gb: 9000, walltime: '02:00:00' }));
    assert.ok(validateRemoteResources({ cpus: 8, ram_gb: 32, walltime: '00:00:00' }));
    assert.ok(validateRemoteResources({ cpus: 8, ram_gb: 32, walltime: '2h' }));
  });

  it('rejects shell metacharacters and traversal in partition and remote_snapshot', () => {
    assert.ok(
      validateRemoteResources({
        cpus: 8,
        ram_gb: 32,
        walltime: '02:00:00',
        partition: 'general; rm -rf /',
      }),
    );
    assert.ok(
      validateRemoteResources({
        cpus: 8,
        ram_gb: 32,
        walltime: '02:00:00',
        remote_snapshot: '/scratch/$(whoami)/snap.hdf5',
      }),
    );
    assert.ok(
      validateRemoteResources({
        cpus: 8,
        ram_gb: 32,
        walltime: '02:00:00',
        remote_snapshot: '../etc/passwd',
      }),
    );
  });
});

describe('resolveRemoteDisplayTarget', () => {
  it('returns remote host only when mode is remote and state is connected', () => {
    assert.deepEqual(
      resolveRemoteDisplayTarget({
        mode: 'remote',
        state: 'connected',
        remote_node: 'c042.hpc.example.edu',
        profile: { ssh_host: 'sol' },
      }),
      { mode: 'remote', host: 'c042.hpc.example.edu' },
    );
    assert.deepEqual(
      resolveRemoteDisplayTarget({
        mode: 'remote',
        state: 'error',
        remote_node: 'c042.hpc.example.edu',
      }),
      { mode: 'local', host: null },
    );
    assert.deepEqual(resolveRemoteDisplayTarget({ mode: 'local', state: 'disconnected' }), {
      mode: 'local',
      host: null,
    });
  });
});

describe('parseSlurmGpuTypeFromGres', () => {
  it('strips topology suffixes and ignores bare numeric GPU counts', () => {
    assert.equal(parseSlurmGpuTypeFromGres('gpu:2(S:0-1)'), null);
    assert.equal(parseSlurmGpuTypeFromGres('gpu:2'), null);
    assert.equal(parseSlurmGpuTypeFromGres('gpu:a100:4(S:0-1)'), 'a100');
    assert.equal(parseSlurmGpuTypeFromGres('gpu:H100_SXM:8'), 'h100_sxm');
    assert.equal(parseSlurmGpuTypeFromGres('tmp:500g,gpu:l40s:2(S:0)'), 'l40s');
    assert.equal(parseSlurmGpuTypeFromGres('gpu:bad;rm:1'), null);
    assert.equal(parseSlurmGpuTypeFromGres('(null)'), null);
  });
});
