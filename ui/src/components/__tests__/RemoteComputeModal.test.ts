import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { withDom } from '../../test/domHarness';
import { RemoteComputeModal } from '../RemoteComputeModal';

const LOCAL_HW = {
  hostname: 'local-ws',
  os: 'Linux',
  arch: 'x86_64',
  cpus: 16,
  ram_gb: 64,
  gpus: [],
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await new Promise((r) => setTimeout(r, 15));
}

describe('RemoteComputeModal DOM behavioral tests', () => {
  it('surfaces st.error and shows Disconnect & Cancel Job when recovered in error state', async () => {
    await withDom(async () => {
      const calls: Array<{ url: string; method: string }> = [];
      let statusPayload: Record<string, unknown> = {
        mode: 'local',
        state: 'error',
        job_id: '98765',
        tunnel_pid: 4321,
        error: 'Recovered orphaned remote session from previous server instance',
        local_hardware: LOCAL_HW,
      };
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        calls.push({ url, method });
        if (url.endsWith('/api/remote/profiles')) {
          return jsonResponse({
            profiles: [],
            discovered_hosts: [],
            ssh_config_found: false,
            local_hardware: LOCAL_HW,
          });
        }
        if (url.endsWith('/api/remote/status')) {
          return jsonResponse(statusPayload);
        }
        if (url.endsWith('/api/remote/disconnect')) {
          statusPayload = { mode: 'local', state: 'disconnected', local_hardware: LOCAL_HW };
          return jsonResponse({ ok: true, message: 'Cancelled job 98765' });
        }
        return jsonResponse({
          resolved_scheduler: 'slurm',
          submit_command: 'sbatch',
          script: '#!/usr/bin/env bash',
          tunnel_command: 'ssh -N -L ...',
          rayon_num_threads: 16,
          cache_max_mb: 16384,
          enforcement_summary: 'ok',
        });
      }) as typeof fetch;

      try {
        const modal = new RemoteComputeModal({});
        document.body.appendChild(modal.el);
        modal.open();
        await flushMicrotasks();

        const banner = document.querySelector<HTMLElement>('[data-slot="error-banner"]')!;
        assert.equal(banner.hidden, false);
        assert.match(banner.textContent ?? '', /Recovered orphaned remote session/);

        const discBtn = document.querySelector<HTMLButtonElement>('[data-action="disconnect"]')!;
        assert.equal(discBtn.hidden, false);
        assert.match(discBtn.textContent ?? '', /Disconnect & Cancel Job 98765/);

        discBtn.click();
        await flushMicrotasks();

        assert.ok(calls.some((c) => c.url.endsWith('/api/remote/disconnect') && c.method === 'POST'));
        assert.equal(banner.hidden, true);
        assert.equal(discBtn.hidden, true);

        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });

  it('keeps polling after HTTP 408 on connect and transitions to connected', async () => {
    await withDom(async () => {
      let statusCalls = 0;
      const origFetch = globalThis.fetch;
      const origSetInterval = window.setInterval;
      const pollHolder: { fn: (() => void) | null } = { fn: null };
      window.setInterval = ((fn: TimerHandler) => {
        if (typeof fn === 'function') pollHolder.fn = fn as () => void;
        return 777 as unknown as number;
      }) as typeof window.setInterval;

      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith('/api/remote/profiles')) {
          return jsonResponse({
            profiles: [],
            discovered_hosts: [],
            ssh_config_found: false,
            local_hardware: LOCAL_HW,
          });
        }
        if (url.endsWith('/api/remote/status')) {
          statusCalls += 1;
          if (statusCalls <= 2) {
            return jsonResponse({
              mode: 'local',
              state: 'connecting',
              job_id: '55511',
              job_state: 'PENDING',
              local_hardware: LOCAL_HW,
            });
          }
          return jsonResponse({
            mode: 'remote',
            state: 'connected',
            remote_node: 'c042',
            job_id: '55511',
            local_endpoint: 'http://127.0.0.1:18790',
            local_hardware: LOCAL_HW,
          });
        }
        if (url.endsWith('/api/remote/connect')) {
          return jsonResponse({ error: 'Request timed out after 300s' }, 408);
        }
        return jsonResponse({
          resolved_scheduler: 'slurm',
          submit_command: 'sbatch',
          script: '#!/usr/bin/env bash',
          tunnel_command: 'ssh -N -L ...',
          rayon_num_threads: 16,
          cache_max_mb: 16384,
          enforcement_summary: 'ok',
        });
      }) as typeof fetch;

      try {
        const modal = new RemoteComputeModal({});
        document.body.appendChild(modal.el);
        modal.open();
        await flushMicrotasks();

        // refreshAll saw state=connecting and armed polling
        assert.ok(pollHolder.fn, 'refreshAll must arm connect polling when state is connecting');

        // Trigger connect that returns 408
        const connectBtn = document.querySelector<HTMLButtonElement>('[data-action="connect"]')!;
        connectBtn.disabled = false;
        connectBtn.click();
        await flushMicrotasks();

        // Trigger the still-active poll callback -> transitions to connected
        assert.ok(pollHolder.fn);
        pollHolder.fn();
        await flushMicrotasks();

        const badge = document.querySelector<HTMLElement>('[data-slot="header-badge"]')!;
        assert.match(badge.textContent ?? '', /Connected: c042/);

        modal.destroy();
      } finally {
        window.setInterval = origSetInterval;
        globalThis.fetch = origFetch;
      }
    });
  });

  it('parses Slurm GRES topology suffixes, supports 1024c/8192GB/16GPU profiles, skips empty preview, resets host fields, and avoids nested buttons', async () => {
    await withDom(async () => {
      const previewBodies: Array<Record<string, unknown>> = [];
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith('/api/remote/profiles')) {
          return jsonResponse({
            profiles: [
              {
                id: 'big-node',
                name: 'Big Node',
                ssh_host: 'perlmutter',
                user: 'hpc',
                port: 22,
                scheduler: 'slurm',
                cpus: 512,
                ram_gb: 2048,
                gpus: 12,
                gpu_type: 'a100',
                partition: 'bigmem',
                account: 'm1234',
                walltime: '04:00:00',
                remote_binary: '/opt/cgs-server',
                remote_cache_dir: '/scratch/cache',
                remote_snapshot: '/scratch/snap.hdf5',
              },
            ],
            discovered_hosts: [
              { alias: 'sol', hostname: 'sol.asu.edu', user: 'astro', port: 22 },
            ],
            ssh_config_found: true,
            ssh_config_path: '~/.ssh/config',
            local_hardware: LOCAL_HW,
          });
        }
        if (url.endsWith('/api/remote/status')) {
          return jsonResponse({ mode: 'local', state: 'disconnected', local_hardware: LOCAL_HW });
        }
        if (url.endsWith('/api/remote/probe')) {
          return jsonResponse({
            reachable: true,
            hostname: 'sol',
            os: 'Linux',
            cpus: 64,
            ram_gb: 256,
            gpus: [],
            scheduler: 'slurm',
            detected_schedulers: ['slurm'],
            partitions: [
              { name: 'gpu-anon', cpus_per_node: 64, memory_gb: 256, gres: 'gpu:2(S:0-1)' },
              { name: 'gpu-a100', cpus_per_node: 64, memory_gb: 256, gres: 'gpu:a100:4(S:0-1)' },
            ],
            remote_cgs_found: true,
            remote_cgs_path: 'cgs-server',
            probe_ms: 42,
          });
        }
        if (url.endsWith('/api/remote/preview-script')) {
          previewBodies.push(JSON.parse(String(init?.body ?? '{}')));
          return jsonResponse({
            resolved_scheduler: 'slurm',
            submit_command: 'sbatch',
            script: '#!/usr/bin/env bash',
            tunnel_command: 'ssh -N -L ...',
            rayon_num_threads: 512,
            cache_max_mb: 16384,
            enforcement_summary: 'ok',
          });
        }
        return jsonResponse({});
      }) as typeof fetch;

      try {
        const modal = new RemoteComputeModal({});
        document.body.appendChild(modal.el);
        modal.open();
        await flushMicrotasks();

        // High-core/RAM/GPU profile syncs to DOM without clamping to 256/1024/8
        const cpusNum = document.querySelector<HTMLInputElement>('[data-field="cpus_num"]')!;
        const ramNum = document.querySelector<HTMLInputElement>('[data-field="ram_num"]')!;
        const gpusNum = document.querySelector<HTMLInputElement>('[data-field="gpus_num"]')!;
        assert.equal(cpusNum.value, '512');
        assert.equal(ramNum.value, '2048');
        assert.equal(gpusNum.value, '12');

        // Rail profile item must NOT nest delete button inside another button / role="button"
        const delBtn = document.querySelector<HTMLButtonElement>('[data-delete-profile="big-node"]')!;
        assert.ok(delBtn);
        assert.equal(delBtn.parentElement?.getAttribute('role'), null);
        assert.equal(delBtn.closest('[data-profile-id]'), null);

        // Selecting discovered SSH host resets prior profile's partition/account/snapshot
        const sshBtn = document.querySelector<HTMLButtonElement>('[data-ssh-alias="sol"]')!;
        sshBtn.click();
        await flushMicrotasks();
        assert.equal(document.querySelector<HTMLInputElement>('[data-field="partition"]')!.value, '');
        assert.equal(document.querySelector<HTMLInputElement>('[data-field="account"]')!.value, '');
        assert.equal(document.querySelector<HTMLInputElement>('[data-field="remote_snapshot"]')!.value, '');

        // Probe and click partition with GRES `gpu:2(S:0-1)` -> gpu_type must be empty (not `2(s`)
        document.querySelector<HTMLButtonElement>('[data-action="probe"]')!.click();
        await flushMicrotasks();
        document.querySelector<HTMLButtonElement>('[data-apply-partition="gpu-anon"]')!.click();
        assert.equal(document.querySelector<HTMLInputElement>('[data-field="gpu_type"]')!.value, '');

        // Click partition with GRES `gpu:a100:4(S:0-1)` -> gpu_type must be `a100`
        document.querySelector<HTMLButtonElement>('[data-apply-partition="gpu-a100"]')!.click();
        assert.equal(document.querySelector<HTMLInputElement>('[data-field="gpu_type"]')!.value, 'a100');

        // Clicking + New clears ssh_host and must NOT call preview-script with fake 'cluster-login'
        const previewsBeforeNew = previewBodies.length;
        document.querySelector<HTMLButtonElement>('[data-action="new-profile"]')!.click();
        await new Promise((r) => setTimeout(r, 180));
        assert.equal(previewBodies.length, previewsBeforeNew);
        assert.ok(!previewBodies.some((b) => b.ssh_host === 'cluster-login'));

        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });
});
