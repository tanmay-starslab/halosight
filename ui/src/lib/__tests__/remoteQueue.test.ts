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

  it('rejects corrupt entries, invalid/blank job IDs, and normalizes corrupt job_state safely', () => {
    assert.equal(queuedJobLabel(undefined as unknown as null), null);
    assert.equal(queuedJobLabel({ state: 'connecting', job_id: '   ' }), null);
    assert.equal(queuedJobLabel({ state: 'connecting', job_id: 123 as unknown as string }), null);
    assert.equal(queuedJobLabel({ state: 'connecting', job_id: '42;rm -rf /' }), null);
    assert.equal(queuedJobLabel({ state: 'connecting', job_id: '42\n<script>' }), null);
    assert.equal(queuedJobLabel({ state: 'connecting', job_id: 'x'.repeat(129) }), null);

    // Valid scheduler ID formats (Slurm array, PBS server, LSF bracket)
    assert.equal(queuedJobLabel({ state: 'connecting', job_id: '12345_2', job_state: 'running' }), 'Job 12345_2 starting');
    assert.equal(queuedJobLabel({ state: 'connecting', job_id: '99.headnode', job_state: 'pending' }), 'Job 99.headnode queued');
    assert.equal(queuedJobLabel({ state: 'connecting', job_id: '555[1]', job_state: '   ' }), 'Job 555[1] submitted');

    // Corrupt/non-string or invalid job_state never throws
    assert.equal(
      queuedJobLabel({ state: 'connecting', job_id: '42', job_state: 99 as unknown as string }),
      'Job 42 submitted',
    );
    assert.equal(
      queuedJobLabel({ state: 'connecting', job_id: '42', job_state: 'BAD\nSTATE' }),
      'Job 42 submitted',
    );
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

  it('rejects corrupt non-object/non-string inputs and enforces GPU/walltime bounds without throwing', () => {
    assert.ok(validateRemoteResources(null as unknown as Parameters<typeof validateRemoteResources>[0]));
    assert.ok(validateRemoteResources({ cpus: 4, ram_gb: 16, walltime: 120 as unknown as string }));
    assert.ok(
      validateRemoteResources({
        cpus: 4,
        ram_gb: 16,
        walltime: '02:00:00',
        partition: 42 as unknown as string,
      }),
    );
    assert.ok(
      validateRemoteResources({
        cpus: 4,
        ram_gb: 16,
        walltime: '02:00:00',
        remote_snapshot: {} as unknown as string,
      }),
    );
    assert.ok(validateRemoteResources({ cpus: 4, ram_gb: 16, gpus: -1, walltime: '02:00:00' }));
    assert.ok(validateRemoteResources({ cpus: 4, ram_gb: 16, gpus: 17, walltime: '02:00:00' }));
    assert.ok(validateRemoteResources({ cpus: 4, ram_gb: 16, gpus: 1.5, walltime: '02:00:00' }));
    assert.ok(validateRemoteResources({ cpus: 4, ram_gb: 16, walltime: '721:00:00' }));
    assert.ok(validateRemoteResources({ cpus: 4, ram_gb: 16, walltime: '02:60:00' }));
    assert.ok(validateRemoteResources({ cpus: 4, ram_gb: 16, walltime: '02:00:60' }));
    assert.equal(validateRemoteResources({ cpus: 4, ram_gb: 16, walltime: '720:59:59' }), null);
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

  it('guards corrupt non-string/control-char/oversized remote hosts and states', () => {
    assert.deepEqual(
      resolveRemoteDisplayTarget(undefined as unknown as null),
      { mode: 'local', host: null },
    );
    assert.deepEqual(
      resolveRemoteDisplayTarget({ mode: 'remote', state: 123 as unknown as string, remote_node: 'node01' }),
      { mode: 'local', host: null },
    );
    assert.deepEqual(
      resolveRemoteDisplayTarget({
        mode: 'remote',
        state: 'connected',
        remote_node: 'bad\nhost',
        profile: { ssh_host: 'sol.asu.edu' },
      }),
      { mode: 'remote', host: 'sol.asu.edu' },
    );
    assert.deepEqual(
      resolveRemoteDisplayTarget({
        mode: 'remote',
        state: 'connected',
        remote_node: 'bad\x00host',
        profile: { ssh_host: 'bad host' },
      }),
      { mode: 'local', host: null },
    );
    assert.deepEqual(
      resolveRemoteDisplayTarget({
        mode: 'remote',
        state: 'connected',
        remote_node: 'bad\x7fhost',
        profile: { ssh_host: 'sol.asu.edu' },
      }),
      { mode: 'remote', host: 'sol.asu.edu' },
    );
    assert.deepEqual(
      resolveRemoteDisplayTarget({
        mode: 'remote',
        state: 'connected',
        remote_node: 999 as unknown as string,
        profile: { ssh_host: 'h'.repeat(256) },
      }),
      { mode: 'local', host: null },
    );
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

  it('guards non-string, oversized, traversal, and excessive GRES entry counts', () => {
    assert.equal(parseSlurmGpuTypeFromGres(null as unknown as string), null);
    assert.equal(parseSlurmGpuTypeFromGres(''), null);
    assert.equal(parseSlurmGpuTypeFromGres('gpu:a..b:1'), null);
    assert.equal(parseSlurmGpuTypeFromGres('gpu:-a100:1'), null);
    assert.equal(parseSlurmGpuTypeFromGres(`gpu:${'a'.repeat(4097)}:1`), null);
    const many = `${Array.from({ length: 65 }, () => 'tmp:1g').join(',')},gpu:a100:1`;
    assert.equal(parseSlurmGpuTypeFromGres(many), null);
  });
});
