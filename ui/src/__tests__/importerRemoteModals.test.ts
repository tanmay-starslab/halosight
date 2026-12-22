import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { withDom } from '../test/domHarness';
import {
  RemoteComputeModal,
  parseOptionalPort,
  redactRemoteSecrets,
  validateRemoteEndpointFields,
} from '../components/RemoteComputeModal';
import {
  UniversalImporterModal,
  redactImporterSecrets,
  sanitizeDownloadFilename,
  validateLocalImportPath,
} from '../components/UniversalImporterModal';

// Build synthetic test markers dynamically so static secret scanners never flag fixtures.
const PEM_OPEN = ['-----BEGIN', 'OPENSSH', 'PRIVATE KEY-----'].join(' ');
const PEM_CLOSE = ['-----END', 'OPENSSH', 'PRIVATE KEY-----'].join(' ');
const FAKE_SSH_BLOB = ['ssh-ed25519', 'A'.repeat(28) + 'EXAMPLEKEYMATERIAL', 'user@example'].join(' ');
const FAKE_BEARER = ['Bear' + 'er', 'exampleValue9876543210'].join(' ');
const FAKE_BASIC = ['Bas' + 'ic', 'dXNlcjpwYXNz'].join(' ');
const FAKE_URL_CRED = ['ht' + 'tps://', 'alice', ':', 'notrealpw', '@host.example/path'].join('');
const FAKE_TOKEN_ASSIGN = ['CGS_AUTH_' + 'TOKEN', '=', 'dummyval123456'].join('');
const FAKE_QUERY_TOKEN = ['https://example.org/file?tok' + 'en', '=', 'samplevalue789&ok=1'].join('');

const LOCAL_HW = {
  hostname: 'local-ws',
  os: 'Linux',
  arch: 'x86_64',
  cpus: 16,
  ram_gb: 64,
  gpus: [],
};

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (err: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

function makeValidReport(name = 'test_halo.csv', extra: Record<string, unknown> = {}): Record<string, unknown> {
  const diagExtra = (extra.diagnostics as Record<string, unknown> | undefined) ?? {};
  return {
    detection: {
      format: 'csv',
      format_id: 'csv_table',
      display_name: 'CSV Table',
      confidence: 0.96,
      evidence: ['Detected comma delimiter'],
      ...(extra.detection as Record<string, unknown> | undefined),
    },
    dataset_name: name,
    row_count: 10,
    discovered_columns: [
      { name: 'x', dtype: 'f64', sample_min: -10, sample_max: 10, sample_median: 0, non_finite_count: 0 },
      { name: 'y', dtype: 'f64', sample_min: -10, sample_max: 10, sample_median: 0, non_finite_count: 0 },
      { name: 'z', dtype: 'f64', sample_min: -10, sample_max: 10, sample_median: 0, non_finite_count: 0 },
      { name: 'n_H', dtype: 'f64', sample_min: 1e-4, sample_max: 1.0, sample_median: 0.01, non_finite_count: 0 },
      { name: 'T_K', dtype: 'f64', sample_min: 1e4, sample_max: 1e6, sample_median: 1e5, non_finite_count: 0 },
    ],
    suggested_mapping: { x: 'x', y: 'y', z: 'z', density: 'n_H', temperature: 'T_K' },
    suggested_units: {
      preset: 'astro_kpc_msun_kms',
      length_unit: 'kpc',
      mass_unit: 'msun',
      velocity_unit: 'km_per_s',
      density_unit: 'nh_cm3',
      thermal_unit: 'kelvin',
      metallicity_unit: 'z_solar',
      bfield_unit: 'micro_gauss',
      unit_length_cm: 3.08567758e21,
      unit_mass_g: 1.98847e33,
      unit_velocity_cms: 1e5,
      scale_factor_a: 1.0,
      hubble_h: 0.6774,
      comoving_a_scaling: false,
      little_h_scaling: false,
      gamma: 5 / 3,
      mu: 0.6,
      hydrogen_mass_fraction: 0.76,
      solar_metallicity: 0.0134,
    },
    diagnostics: {
      dataset_name: name,
      format_id: 'csv_table',
      format_label: 'CSV Table',
      num_gas_cells: 10,
      num_dm_particles: 0,
      num_star_particles: 0,
      redshift: 0.0,
      box_size_kpc: 50.0,
      rvir_kpc: 20.0,
      inferred_scale: 'CGM',
      bbox_min_kpc: [-10, -10, -10],
      bbox_max_kpc: [10, 10, 10],
      total_gas_mass_msun: 1e7,
      has_velocities: false,
      has_metallicity: false,
      has_bfield: false,
      log_nh_hist: { label: 'nH', unit: 'cm^-3', min: -4, max: 0, edges: [-4, -2, 0], counts: [5, 5], p16: -3, p50: -2, p84: -1 },
      log_temp_hist: { label: 'T', unit: 'K', min: 4, max: 6, edges: [4, 5, 6], counts: [4, 6], p16: 4.2, p50: 5.0, p84: 5.8 },
      log_mass_hist: { label: 'M', unit: 'Msun', min: 4, max: 6, edges: [4, 5, 6], counts: [5, 5], p16: 4.5, p50: 5.0, p84: 5.5 },
      warnings: [],
      elapsed_ms: 2.5,
      ...diagExtra,
    },
    preview_rows: [],
    notes: Array.isArray(extra.notes) ? extra.notes : [],
  };
}

async function flushAsync(turns = 4): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await new Promise((r) => setTimeout(r, 8));
  }
}

describe('UniversalImporterModal hardened helpers', () => {
  it('redacts PEM blocks, OpenSSH key blobs, auth headers, literal token assignments, and URL credentials', () => {
    const pemSample = `${PEM_OPEN}\nBODYLINE1\nBODYLINE2\n${PEM_CLOSE}`;
    assert.equal(redactImporterSecrets(pemSample), '[REDACTED PRIVATE KEY]');
    assert.equal(redactImporterSecrets(`${PEM_OPEN}\nTRUNCATED`), '[REDACTED PRIVATE KEY]');
    assert.equal(redactImporterSecrets(`leaked ${FAKE_SSH_BLOB}`), 'leaked [REDACTED SSH KEY]');
    assert.equal(redactImporterSecrets(`Authorization: ${FAKE_BEARER}`), 'Authorization: Bearer [REDACTED]');
    assert.equal(redactImporterSecrets(`Authorization: ${FAKE_BASIC}`), 'Authorization: Basic [REDACTED]');
    assert.equal(redactImporterSecrets(FAKE_URL_CRED), 'https://alice:[REDACTED]@host.example/path');
    assert.equal(redactImporterSecrets(FAKE_TOKEN_ASSIGN), 'CGS_AUTH_TOKEN=[REDACTED]');
    assert.equal(redactImporterSecrets(FAKE_QUERY_TOKEN), 'https://example.org/file?token=[REDACTED]&ok=1');

    // Preserve shell variable references, placeholders, and ordinary key file paths.
    assert.equal(redactImporterSecrets('export CGS_AUTH_TOKEN="$CGS_AUTH_TOKEN"'), 'export CGS_AUTH_TOKEN="$CGS_AUTH_TOKEN"');
    assert.equal(redactImporterSecrets('export API_KEY=${MY_KEY}'), 'export API_KEY=${MY_KEY}');
    assert.equal(redactImporterSecrets('TOKEN=<generated>'), 'TOKEN=<generated>');
    assert.equal(redactImporterSecrets('IdentityFile ~/.ssh/id_ed25519'), 'IdentityFile ~/.ssh/id_ed25519');
  });

  it('validates local import paths without echoing embedded URL credentials', () => {
    assert.deepEqual(validateLocalImportPath('  /data/snap_050.hdf5  '), {
      path: '/data/snap_050.hdf5',
      error: null,
    });
    assert.deepEqual(validateLocalImportPath('C:\\sims\\snap.tipsy'), {
      path: 'C:\\sims\\snap.tipsy',
      error: null,
    });
    assert.equal(validateLocalImportPath('   ').error, 'Enter a local file path first.');
    assert.match(validateLocalImportPath('/data/bad\0path.csv').error ?? '', /control characters/i);
    assert.match(validateLocalImportPath('a'.repeat(4097)).error ?? '', /too long/i);

    const urlRes = validateLocalImportPath(FAKE_URL_CRED);
    assert.equal(urlRes.path, '');
    assert.match(urlRes.error ?? '', /not a URL/i);
    assert.ok(!(urlRes.error ?? '').includes('notrealpw'));
  });

  it('sanitizes Content-Disposition download filenames against traversal and control chars', () => {
    assert.equal(sanitizeDownloadFilename('../../etc/passwd'), 'passwd');
    assert.equal(sanitizeDownloadFilename('C:\\evil\\bad name.arrow'), 'bad_name.arrow');
    assert.equal(sanitizeDownloadFilename('..'), 'halosight_snapshot.arrow');
    assert.equal(sanitizeDownloadFilename('...hidden.arrow'), 'hidden.arrow');
    assert.equal(sanitizeDownloadFilename('foo\r\nbar.arrow'), 'foobar.arrow');
    assert.equal(sanitizeDownloadFilename(''), 'halosight_snapshot.arrow');
    assert.equal(sanitizeDownloadFilename('a'.repeat(200)).length, 128);
  });
});

describe('UniversalImporterModal offline DOM hardening', () => {
  it('enforces drag-safe backdrop close, retries after corrupt catalog, redacts secrets, sanitizes export names, and guards huge histograms', async () => {
    await withDom(async ({ window, document }) => {
      const origFetch = globalThis.fetch;
      const origCreateObjUrl = URL.createObjectURL;
      const origRevokeObjUrl = URL.revokeObjectURL;
      const origAnchorClick = window.HTMLAnchorElement.prototype.click;

      let catalogCalls = 0;
      let inspectCalls = 0;
      let revokedCount = 0;
      const downloadedNames: string[] = [];

      URL.createObjectURL = () => 'blob:importer-offline';
      URL.revokeObjectURL = () => {
        revokedCount += 1;
      };
      window.HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
        downloadedNames.push(this.download);
      };

      const bigCounts = Array.from({ length: 140_000 }, () => 1);
      bigCounts[10] = 42;

      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith('/api/import/formats')) {
          catalogCalls += 1;
          if (catalogCalls === 1) {
            // Corrupt catalog shape must not throw or permanently poison cache
            return jsonResponse({ unit_presets: 'bad', demo_fixtures: null });
          }
          return jsonResponse({
            supported_formats: [],
            unit_presets: [],
            demo_fixtures: [
              {
                id: 'swift_eagle',
                title: 'SWIFT Halo',
                code: 'SWIFT',
                format_id: 'swift_hdf5',
                subtitle: 'Test fixture',
                filename: 'eagle.json',
                scale: 'CGM',
                redshift: 0.25,
                gas_cells: 10,
                unit_preset: 'swift',
              },
            ],
            canonical_targets: [],
          });
        }
        if (url.endsWith('/api/import/inspect')) {
          inspectCalls += 1;
          if (inspectCalls === 1) {
            return jsonResponse({ error: `denied: ${FAKE_BEARER} ${FAKE_URL_CRED}` }, 403);
          }
          return jsonResponse(
            makeValidReport('huge_hist.csv', {
              detection: { evidence: [`Evidence ${FAKE_TOKEN_ASSIGN}`] },
              notes: [`Warning: note ${FAKE_SSH_BLOB}`],
              diagnostics: {
                warnings: [`Warn ${FAKE_BEARER}`],
                log_nh_hist: {
                  label: 'nH',
                  unit: 'cm^-3',
                  min: -4,
                  max: 0,
                  edges: [],
                  counts: bigCounts,
                  p16: -3,
                  p50: -2,
                  p84: -1,
                },
              },
            }),
          );
        }
        if (url.endsWith('/api/import/columnar/export')) {
          return new Response(new Uint8Array([1, 2, 3, 4]), {
            status: 200,
            headers: {
              'content-disposition': "attachment; filename*=UTF-8''..%2F..%2Fevil%20snap.arrow",
              'x-cgs-columnar-rows': '10',
              'x-cgs-columnar-cols': '5',
              'x-cgs-columnar-batches': '1',
            },
          });
        }
        return jsonResponse({ error: 'not found' }, 404);
      }) as typeof fetch;

      const modal = new UniversalImporterModal();
      document.body.appendChild(modal.el);
      try {
        // 1. Corrupt catalog + redacted error response
        modal.open();
        await flushAsync();
        const statusEl = modal.el.querySelector<HTMLElement>('[data-slot="status"]')!;
        assert.equal(statusEl.classList.contains('is-error'), true);
        assert.match(statusEl.textContent ?? '', /Bearer \[REDACTED\]/);
        assert.ok(!(statusEl.textContent ?? '').includes('exampleValue9876543210'));
        assert.ok(!(statusEl.textContent ?? '').includes('notrealpw'));

        // 2. Drag-safe backdrop click: pointerdown inside card + click on backdrop must NOT close
        const card = modal.el.querySelector<HTMLElement>('.modal-card')!;
        card.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, button: 0 }) as unknown as Event);
        modal.el.dispatchEvent(new window.MouseEvent('click', { bubbles: true, button: 0 }) as unknown as Event);
        assert.equal(modal.isOpen(), true);

        // Direct click on backdrop closes
        modal.el.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, button: 0 }) as unknown as Event);
        modal.el.dispatchEvent(new window.MouseEvent('click', { bubbles: true, button: 0 }) as unknown as Event);
        assert.equal(modal.isOpen(), false);

        // 3. Re-opening retries /api/import/formats cleanly, renders 140k-bin histogram without stack overflow, redacts warnings/notes/evidence
        modal.open('swift_eagle');
        await flushAsync(6);
        assert.equal(catalogCalls, 2);
        const metaText = modal.el.querySelector('[data-slot="meta-box"]')?.textContent ?? '';
        const warnText = modal.el.querySelector('[data-slot="warnings-box"]')?.textContent ?? '';
        assert.match(metaText, /\[REDACTED\]/);
        assert.match(metaText, /\[REDACTED SSH KEY\]/);
        assert.match(warnText, /Bearer \[REDACTED\]/);
        assert.ok(!metaText.includes('dummyval123456'));
        assert.ok(!warnText.includes('exampleValue9876543210'));

        const activePill = modal.el.querySelector<HTMLButtonElement>('[data-demo-id="swift_eagle"]');
        assert.equal(activePill?.getAttribute('aria-pressed'), 'true');

        // 4. Arrow export sanitizes RFC 5987 traversal filename and revokes blob URL
        const exportBtn = modal.el.querySelector<HTMLButtonElement>('[data-action="export-columnar"]')!;
        exportBtn.click();
        await flushAsync();
        assert.deepEqual(downloadedNames, ['evil_snap.arrow']);
        assert.equal(revokedCount, 1);
        assert.equal(exportBtn.getAttribute('aria-busy'), 'false');

        // 5. openWithPath rejects URL without echoing credentials or issuing inspect fetch
        const inspectsBeforeUrl = inspectCalls;
        modal.openWithPath(FAKE_URL_CRED);
        await flushAsync();
        assert.equal(inspectCalls, inspectsBeforeUrl);
        assert.match(statusEl.textContent ?? '', /not a URL/i);
        assert.ok(!(statusEl.textContent ?? '').includes('notrealpw'));
      } finally {
        modal.destroy();
        window.HTMLAnchorElement.prototype.click = origAnchorClick;
        URL.createObjectURL = origCreateObjUrl;
        URL.revokeObjectURL = origRevokeObjUrl;
        globalThis.fetch = origFetch;
      }
    });
  });
});

describe('RemoteComputeModal hardened helpers', () => {
  it('redacts secrets while keeping SSH key paths and variable placeholders intact', () => {
    assert.equal(redactRemoteSecrets(`${PEM_OPEN}\nDATA\n${PEM_CLOSE}`), '[REDACTED PRIVATE KEY]');
    assert.equal(redactRemoteSecrets(`err ${FAKE_SSH_BLOB}`), 'err [REDACTED SSH KEY]');
    assert.equal(redactRemoteSecrets(`hdr ${FAKE_BEARER}`), 'hdr Bearer [REDACTED]');
    assert.equal(redactRemoteSecrets(FAKE_URL_CRED), 'https://alice:[REDACTED]@host.example/path');
    assert.equal(redactRemoteSecrets(FAKE_TOKEN_ASSIGN), 'CGS_AUTH_TOKEN=[REDACTED]');
    assert.equal(redactRemoteSecrets('export CGS_AUTH_TOKEN="$CGS_AUTH_TOKEN"'), 'export CGS_AUTH_TOKEN="$CGS_AUTH_TOKEN"');
    assert.equal(redactRemoteSecrets('IdentityFile ~/.ssh/id_ed25519'), 'IdentityFile ~/.ssh/id_ed25519');
  });

  it('validates optional SSH ports and blocks option/shell injection on endpoint fields', () => {
    assert.deepEqual(parseOptionalPort(''), { value: null, error: null });
    assert.deepEqual(parseOptionalPort('22'), { value: 22, error: null });
    assert.deepEqual(parseOptionalPort('65535'), { value: 65535, error: null });
    assert.ok(parseOptionalPort('0').error);
    assert.ok(parseOptionalPort('65536').error);
    assert.ok(parseOptionalPort('-22').error);
    assert.ok(parseOptionalPort('22.5').error);
    assert.ok(parseOptionalPort('abc').error);

    assert.equal(
      validateRemoteEndpointFields({
        ssh_host: 'sol.asu.edu',
        user: 'astro_1',
        port: '22',
        remote_binary: '~/bin/cgs-server',
        remote_cache_dir: '/scratch/astro/cache',
      }),
      null,
    );
    assert.equal(validateRemoteEndpointFields({ ssh_host: '[::1]' }), null);
    assert.ok(validateRemoteEndpointFields({ ssh_host: '-oProxyCommand=id' }));
    assert.ok(validateRemoteEndpointFields({ ssh_host: 'sol;whoami' }));
    assert.ok(validateRemoteEndpointFields({ ssh_host: 'https://host.example/path' }));
    assert.ok(validateRemoteEndpointFields({ ssh_host: 'sol', user: 'bad user' }));
    assert.ok(validateRemoteEndpointFields({ ssh_host: 'sol', remote_binary: 'cgs$(id)' }));
    assert.ok(validateRemoteEndpointFields({ ssh_host: 'sol', remote_cache_dir: '/scratch/../etc' }));
  });
});

describe('RemoteComputeModal offline DOM hardening', () => {
  it('aborts all in-flight requests on close/destroy, ignores open() after destroy, and rejects stale status polls', async () => {
    await withDom(async ({ document }) => {
      const origFetch = globalThis.fetch;
      const seenSignals: Array<{ url: string; signal?: AbortSignal }> = [];
      const firstStatus = deferred<Response>();
      const secondStatus = deferred<Response>();
      let statusCount = 0;

      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        seenSignals.push({ url, signal: init?.signal ?? undefined });
        if (url.endsWith('/api/remote/profiles') || url.endsWith('/api/remote/probe') || url.endsWith('/api/remote/preview-script') || url.endsWith('/api/remote/disconnect')) {
          return new Promise<Response>(() => {});
        }
        if (url.endsWith('/api/remote/status')) {
          statusCount += 1;
          return statusCount === 1 ? firstStatus.promise : secondStatus.promise;
        }
        return jsonResponse({});
      }) as typeof fetch;

      const statuses: string[] = [];
      const modal = new RemoteComputeModal({
        onStatusChange: (st) => statuses.push(st.state),
      });
      document.body.appendChild(modal.el);
      try {
        // 1. close() aborts in-flight refreshAll (profiles) and preview
        modal.open();
        const profSig = seenSignals.find((s) => s.url.endsWith('/api/remote/profiles'))?.signal;
        assert.ok(profSig);
        assert.equal(profSig.aborted, false);
        modal.close({ silent: true });
        assert.equal(profSig.aborted, true, 'close() must abort in-flight /api/remote/profiles fetch');

        // 2. Stale syncStatusSilently response must not overwrite newer response
        const p1 = modal.syncStatusSilently();
        const p2 = modal.syncStatusSilently();
        secondStatus.resolve(jsonResponse({ mode: 'remote', state: 'connected', remote_node: 'c001', local_hardware: LOCAL_HW }));
        await p2;
        firstStatus.resolve(jsonResponse({ mode: 'local', state: 'error', error: 'stale', local_hardware: LOCAL_HW }));
        await p1;
        assert.deepEqual(statuses, ['connected']);

        // 3. Re-open and kick off probe + disconnect, verify destroy() aborts both and blocks future open()
        modal.open();
        const hostInput = modal.el.querySelector<HTMLInputElement>('[data-field="ssh_host"]')!;
        hostInput.value = 'sol';
        hostInput.dispatchEvent(new Event('input', { bubbles: true }));
        modal.el.querySelector<HTMLButtonElement>('[data-action="probe"]')!.click();
        const discBtn = modal.el.querySelector<HTMLButtonElement>('[data-action="disconnect"]')!;
        discBtn.hidden = false;
        discBtn.disabled = false;
        discBtn.click();

        const probeSig = seenSignals.filter((s) => s.url.endsWith('/api/remote/probe')).pop()?.signal;
        const discSig = seenSignals.filter((s) => s.url.endsWith('/api/remote/disconnect')).pop()?.signal;
        assert.ok(probeSig && discSig);
        modal.destroy();
        assert.equal(probeSig.aborted, true, 'destroy() must abort probe fetch');
        assert.equal(discSig.aborted, true, 'destroy() must abort disconnect fetch');

        const fetchCountAfterDestroy = seenSignals.length;
        modal.open();
        assert.equal(modal.isOpen(), false);
        assert.equal(seenSignals.length, fetchCountAfterDestroy);
      } finally {
        modal.destroy();
        globalThis.fetch = origFetch;
      }
    });
  });

  it('handles non-JSON errors, missing hardware metrics without NaN, redacts secrets including clipboard, and enforces ARIA/Escape/drag guards', async () => {
    await withDom(async ({ window, document }) => {
      const origFetch = globalThis.fetch;
      const origClipboard = Object.getOwnPropertyDescriptor(globalThis.navigator, 'clipboard');
      const copied: string[] = [];
      Object.defineProperty(globalThis.navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: async (txt: string) => {
            copied.push(txt);
          },
        },
      });

      const notices: Array<{ msg: string; sub?: string }> = [];
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        if (url.endsWith('/api/remote/profiles') && method === 'GET') {
          return jsonResponse({
            profiles: [
              {
                id: 'p1',
                name: 'Sol',
                ssh_host: 'sol',
                scheduler: 'slurm',
                cpus: 16,
                ram_gb: 64,
                gpus: 0,
                walltime: '02:00:00',
                remote_binary: 'cgs-server',
              },
            ],
            discovered_hosts: [
              {
                alias: 'cluster',
                hostname: 'cluster.example',
                identity_file: '/home/secretuser/.ssh/private_key_never_show',
              },
            ],
            ssh_config_path: `/home/u/${FAKE_URL_CRED}`,
            local_hardware: { hostname: 'ws', os: 'Linux', arch: 'x86_64', cpus: 8, ram_gb: 32 },
          });
        }
        if (url.includes('/api/remote/profiles/') && method === 'DELETE') {
          return new Response('<html>502 Bad Gateway</html>', { status: 502 });
        }
        if (url.endsWith('/api/remote/status')) {
          return jsonResponse({
            mode: 'local',
            state: 'error',
            error: `Auth failed: ${FAKE_BEARER} ${FAKE_SSH_BLOB}`,
            local_hardware: { hostname: 'ws', os: 'Linux', arch: 'x86_64', cpus: 8, ram_gb: 32 },
          });
        }
        if (url.endsWith('/api/remote/preview-script')) {
          return jsonResponse({
            resolved_scheduler: 'slurm',
            submit_command: `sbatch ${FAKE_TOKEN_ASSIGN}`,
            script: `#!/usr/bin/env bash\nexport CGS_AUTH_TOKEN="$CGS_AUTH_TOKEN"\n# ${FAKE_BEARER}\n`,
            tunnel_command: `ssh -N -L 8790:127.0.0.1:8790 ${FAKE_URL_CRED}`,
            rayon_num_threads: 16,
            cache_max_mb: 16384,
            enforcement_summary: 'ok',
          });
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
            partitions: [{ name: 'general', is_default: true, gres: '(null)', max_time: '04:00:00' }],
            remote_cgs_found: true,
            remote_cgs_path: `/opt/${FAKE_TOKEN_ASSIGN}`,
            probe_ms: 15,
          });
        }
        return jsonResponse({ error: 'unexpected' }, 500);
      }) as typeof fetch;

      const modal = new RemoteComputeModal({
        onNotify: (msg, sub) => notices.push({ msg, sub }),
      });
      document.body.appendChild(modal.el);
      try {
        modal.open();
        await flushAsync(5);

        // 1. Secrets redacted across banner, ssh config hint, preview code, and identity_file omitted
        const banner = modal.el.querySelector<HTMLElement>('[data-slot="error-banner"]')!;
        assert.match(banner.textContent ?? '', /Bearer \[REDACTED\]/);
        assert.match(banner.textContent ?? '', /\[REDACTED SSH KEY\]/);
        assert.ok(!(banner.textContent ?? '').includes('exampleValue9876543210'));
        assert.ok(!modal.el.innerHTML.includes('private_key_never_show'));

        const sshHint = modal.el.querySelector<HTMLElement>('[data-slot="ssh-config-hint"]')!;
        assert.ok(!(sshHint.textContent ?? '').includes('notrealpw'));

        const scriptText = modal.el.querySelector('[data-slot="script-code"]')?.textContent ?? '';
        assert.match(scriptText, /CGS_AUTH_TOKEN="\$CGS_AUTH_TOKEN"/);
        assert.match(scriptText, /Bearer \[REDACTED\]/);
        assert.ok(!scriptText.includes('exampleValue9876543210'));

        const tunnelText = modal.el.querySelector('[data-slot="tunnel-code"]')?.textContent ?? '';
        assert.ok(!tunnelText.includes('notrealpw'));

        // Copy script redacts secrets too
        modal.el.querySelector<HTMLButtonElement>('[data-action="copy-script"]')!.click();
        await flushAsync();
        assert.equal(copied.length, 1);
        assert.ok(!copied[0].includes('exampleValue9876543210'));
        assert.match(copied[0], /CGS_AUTH_TOKEN="\$CGS_AUTH_TOKEN"/);

        // 2. Probe with missing mem_mb/cpus does not render NaN and redacts remote_cgs_path
        modal.el.querySelector<HTMLButtonElement>('[data-action="probe"]')!.click();
        await flushAsync();
        const probeText = modal.el.querySelector('[data-slot="probe-strip"]')?.textContent ?? '';
        assert.ok(!probeText.includes('NaN'));
        assert.ok(!probeText.includes('dummyval123456'));

        // 3. Failed DELETE (non-JSON 502) displays honest error banner
        modal.el.querySelector<HTMLButtonElement>('[data-delete-profile="p1"]')!.click();
        await flushAsync();
        assert.equal(banner.hidden, false);
        assert.match(banner.textContent ?? '', /Failed to delete profile \(502\)/);

        // 4. Scheduler radiogroup ARIA & keyboard navigation
        const radios = Array.from(modal.el.querySelectorAll<HTMLButtonElement>('[data-scheduler]'));
        assert.equal(radios.every((r) => r.getAttribute('role') === 'radio'), true);
        const slurmBtn = radios.find((r) => r.dataset.scheduler === 'slurm')!;
        slurmBtn.focus();
        slurmBtn.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }) as unknown as Event);
        const pbsBtn = radios.find((r) => r.dataset.scheduler === 'pbs')!;
        assert.equal(pbsBtn.getAttribute('aria-checked'), 'true');
        assert.equal(pbsBtn.getAttribute('tabindex'), '0');
        assert.equal(slurmBtn.getAttribute('tabindex'), '-1');
        assert.equal(document.activeElement, pbsBtn);

        // 5. Drag-safe backdrop click stays open; Escape during IME composition stays open; normal Escape closes
        const card = modal.el.querySelector<HTMLElement>('.modal-card')!;
        card.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true, button: 0 }) as unknown as Event);
        modal.el.dispatchEvent(new window.MouseEvent('click', { bubbles: true, button: 0 }) as unknown as Event);
        assert.equal(modal.isOpen(), true);

        const composingEsc = new window.KeyboardEvent('keydown', {
          key: 'Escape',
          bubbles: true,
          cancelable: true,
          isComposing: true,
        });
        window.dispatchEvent(composingEsc);
        assert.equal(modal.isOpen(), true);

        const realEsc = new window.KeyboardEvent('keydown', {
          key: 'Escape',
          bubbles: true,
          cancelable: true,
        });
        window.dispatchEvent(realEsc);
        assert.equal(modal.isOpen(), false);

        assert.ok(notices.length >= 1);
      } finally {
        modal.destroy();
        if (origClipboard) {
          Object.defineProperty(globalThis.navigator, 'clipboard', origClipboard);
        } else {
          delete (globalThis.navigator as unknown as Record<string, unknown>).clipboard;
        }
        globalThis.fetch = origFetch;
      }
    });
  });

  it('does not abort slow in-flight status polls on 3s polling ticks and reconciles status when closed during disconnect', async () => {
    await withDom(async ({ window, document }) => {
      const origFetch = globalThis.fetch;
      const origSetInterval = window.setInterval;
      const origClearInterval = window.clearInterval;

      const intervalCallbacks = new Map<number, () => void>();
      let nextIntervalId = 100;
      window.setInterval = ((cb: TimerHandler) => {
        const id = nextIntervalId++;
        if (typeof cb === 'function') {
          intervalCallbacks.set(id, cb as () => void);
        }
        return id;
      }) as unknown as typeof window.setInterval;
      window.clearInterval = ((id?: number) => {
        if (typeof id === 'number') intervalCallbacks.delete(id);
      }) as unknown as typeof window.clearInterval;

      const slowStatus1 = deferred<Response>();
      const slowStatus2 = deferred<Response>();
      const connectDeferred = deferred<Response>();
      const disconnectDeferred = deferred<Response>();
      const postDisconnectStatus = deferred<Response>();

      const statusSignals: AbortSignal[] = [];
      let disconnectSignal: AbortSignal | undefined;
      let statusCallCount = 0;

      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith('/api/remote/profiles')) {
          return jsonResponse({
            profiles: [],
            discovered_hosts: [],
            local_hardware: LOCAL_HW,
          });
        }
        if (url.endsWith('/api/remote/preview-script')) {
          return jsonResponse({
            resolved_scheduler: 'slurm',
            submit_command: 'sbatch job.sh',
            script: '#!/usr/bin/env bash\n',
            tunnel_command: 'ssh -N -L 8790:127.0.0.1:8790 sol',
            rayon_num_threads: 16,
            cache_max_mb: 16384,
            enforcement_summary: 'ok',
          });
        }
        if (url.endsWith('/api/remote/connect')) {
          return connectDeferred.promise;
        }
        if (url.endsWith('/api/remote/disconnect')) {
          disconnectSignal = init?.signal ?? undefined;
          return disconnectDeferred.promise;
        }
        if (url.endsWith('/api/remote/status')) {
          statusCallCount += 1;
          if (init?.signal) statusSignals.push(init.signal);
          if (statusCallCount === 1) {
            // Initial refreshAll status: queued job waiting
            return jsonResponse({
              mode: 'remote',
              state: 'connecting',
              job_id: '12345',
              job_state: 'PENDING',
              local_hardware: LOCAL_HW,
            });
          }
          if (statusCallCount === 2) return slowStatus1.promise;
          if (statusCallCount === 3) return slowStatus2.promise;
          return postDisconnectStatus.promise;
        }
        return jsonResponse({});
      }) as typeof fetch;

      const observedStatuses: Array<{ mode: string; state: string; job_id?: string | null }> = [];
      const modal = new RemoteComputeModal({
        onStatusChange: (st) => observedStatuses.push({ mode: st.mode, state: st.state, job_id: st.job_id }),
      });
      document.body.appendChild(modal.el);
      try {
        // 1. Open with connecting state -> starts 3000ms polling via ensureConnectPolling()
        modal.open();
        await flushAsync();
        assert.equal(statusCallCount, 1);
        assert.equal(intervalCallbacks.size, 1);

        // First polling tick starts slowStatus1 (call #2)
        const triggerAllTicks = () => {
          for (const fn of Array.from(intervalCallbacks.values())) fn();
        };
        triggerAllTicks();
        assert.equal(statusCallCount, 2);
        assert.equal(statusSignals[1]?.aborted, false);

        // Subsequent 3s ticks while slowStatus1 is still pending must NOT abort or start a new request
        triggerAllTicks();
        triggerAllTicks();
        assert.equal(statusCallCount, 2);
        assert.equal(statusSignals[1]?.aborted, false, 'slow in-flight poll must not be aborted by next tick');

        // Resolve slowStatus1 -> status updates and next tick issues slowStatus2 (call #3)
        slowStatus1.resolve(
          jsonResponse({
            mode: 'remote',
            state: 'connecting',
            job_id: '12345',
            job_state: 'CONFIGURING',
            local_hardware: LOCAL_HW,
          }),
        );
        await flushAsync();
        assert.equal(observedStatuses.length, 2);

        triggerAllTicks();
        assert.equal(statusCallCount, 3);
        assert.equal(statusSignals[2]?.aborted, false);

        // Also verify runConnect() interval skips while slowStatus2 is still in flight
        const hostInput = modal.el.querySelector<HTMLInputElement>('[data-field="ssh_host"]')!;
        hostInput.value = 'sol';
        hostInput.dispatchEvent(new Event('input', { bubbles: true }));
        modal.el.querySelector<HTMLButtonElement>('[data-action="connect"]')!.click();
        triggerAllTicks();
        triggerAllTicks();
        assert.equal(statusCallCount, 3, 'runConnect polling ticks must skip while status poll is in flight');
        assert.equal(statusSignals[2]?.aborted, false);

        // Finish connect & slowStatus2
        slowStatus2.resolve(
          jsonResponse({
            mode: 'remote',
            state: 'connected',
            remote_node: 'c002',
            job_id: '12345',
            local_hardware: LOCAL_HW,
          }),
        );
        connectDeferred.resolve(
          jsonResponse({
            mode: 'remote',
            state: 'connected',
            remote_node: 'c002',
            job_id: '12345',
            local_hardware: LOCAL_HW,
          }),
        );
        await flushAsync();

        // 2. Click Disconnect and close modal BEFORE /api/remote/disconnect resolves
        const discBtn = modal.el.querySelector<HTMLButtonElement>('[data-action="disconnect"]')!;
        assert.equal(discBtn.hidden, false);
        discBtn.click();
        assert.ok(disconnectSignal);
        assert.equal(disconnectSignal.aborted, false);

        modal.close({ silent: true });
        assert.equal(modal.isOpen(), false);
        assert.equal(disconnectSignal.aborted, false, 'close() must not abort in-flight disconnect');

        // Re-opening mid-disconnect keeps Disconnect disabled; closing again preserves disconnect
        modal.open();
        assert.equal(discBtn.disabled, true);
        modal.close({ silent: true });

        // Server completes disconnect while modal is closed -> reconciles status & fires onStatusChange
        disconnectDeferred.resolve(jsonResponse({ message: 'Disconnected' }));
        postDisconnectStatus.resolve(
          jsonResponse({
            mode: 'local',
            state: 'disconnected',
            local_hardware: LOCAL_HW,
          }),
        );
        await flushAsync(6);

        const lastStatus = observedStatuses[observedStatuses.length - 1];
        assert.deepEqual(lastStatus, { mode: 'local', state: 'disconnected', job_id: undefined });
      } finally {
        modal.destroy();
        window.setInterval = origSetInterval;
        window.clearInterval = origClearInterval;
        globalThis.fetch = origFetch;
      }
    });
  });

  it('does not wedge 3s status polling when refreshAll() overlaps an in-flight poll', async () => {
    await withDom(async ({ window, document }) => {
      const origFetch = globalThis.fetch;
      const origSetInterval = window.setInterval;
      const origClearInterval = window.clearInterval;

      const intervalCallbacks = new Map<number, () => void>();
      let nextIntervalId = 200;
      window.setInterval = ((cb: TimerHandler) => {
        const id = nextIntervalId++;
        if (typeof cb === 'function') {
          intervalCallbacks.set(id, cb as () => void);
        }
        return id;
      }) as unknown as typeof window.setInterval;
      window.clearInterval = ((id?: number) => {
        if (typeof id === 'number') intervalCallbacks.delete(id);
      }) as unknown as typeof window.clearInterval;

      const triggerAllTicks = () => {
        for (const fn of Array.from(intervalCallbacks.values())) fn();
      };

      const poll1 = deferred<Response>();
      const poll2 = deferred<Response>();
      const poll3 = deferred<Response>();
      const statusSignals: AbortSignal[] = [];
      let statusCallCount = 0;

      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        if (url.endsWith('/api/remote/profiles') && method === 'POST') {
          return jsonResponse({
            id: 'saved-1',
            name: 'Sol',
            ssh_host: 'sol',
            scheduler: 'slurm',
            cpus: 16,
            ram_gb: 64,
            gpus: 0,
            walltime: '02:00:00',
            remote_binary: 'cgs-server',
          });
        }
        if (url.endsWith('/api/remote/profiles')) {
          return jsonResponse({
            profiles: [],
            discovered_hosts: [],
            local_hardware: LOCAL_HW,
          });
        }
        if (url.endsWith('/api/remote/preview-script')) {
          return jsonResponse({
            resolved_scheduler: 'slurm',
            submit_command: 'sbatch job.sh',
            script: '#!/usr/bin/env bash\n',
            tunnel_command: 'ssh -N -L 8790:127.0.0.1:8790 sol',
            rayon_num_threads: 16,
            cache_max_mb: 16384,
            enforcement_summary: 'ok',
          });
        }
        if (url.endsWith('/api/remote/status')) {
          statusCallCount += 1;
          if (init?.signal) statusSignals.push(init.signal);
          if (statusCallCount === 2) return poll1.promise;
          if (statusCallCount === 4) return poll2.promise;
          if (statusCallCount === 6) return poll3.promise;
          return jsonResponse({
            mode: 'remote',
            state: 'connecting',
            job_id: '54321',
            job_state: 'PENDING',
            local_hardware: LOCAL_HW,
          });
        }
        return jsonResponse({});
      }) as typeof fetch;

      const observedJobStates: Array<string | null | undefined> = [];
      const modal = new RemoteComputeModal({
        onStatusChange: (st) => observedJobStates.push(st.job_state),
      });
      document.body.appendChild(modal.el);
      try {
        // 1. Initial open -> refreshAll() (status #1) returns connecting and starts polling
        modal.open();
        await flushAsync();
        assert.equal(statusCallCount, 1);
        assert.equal(intervalCallbacks.size, 1);

        // Start in-flight 3s poll #1 (status #2)
        triggerAllTicks();
        assert.equal(statusCallCount, 2);
        assert.equal(statusSignals[1]?.aborted, false);

        // 2. Close + reopen while poll #1 is in flight -> refreshAll() (status #3) aborts & clears statusAbort
        modal.close({ silent: true });
        modal.open();
        await flushAsync();
        assert.equal(statusCallCount, 3);
        assert.equal(statusSignals[1]?.aborted, true, 'reopen refreshAll() must abort superseded status poll');

        // Settle superseded poll #1 (late response must not wedge polling or overwrite state)
        poll1.resolve(
          jsonResponse({
            mode: 'remote',
            state: 'connecting',
            job_id: '54321',
            job_state: 'STALE_1',
            local_hardware: LOCAL_HW,
          }),
        );
        await flushAsync();

        // Next 3s tick must issue poll #2 (status #4) rather than returning null indefinitely
        triggerAllTicks();
        assert.equal(statusCallCount, 4, '3s poll tick after reopen refreshAll() must not be wedged');
        assert.equal(statusSignals[3]?.aborted, false);

        // 3. Save profile while poll #2 is in flight -> refreshAll() (status #5) aborts & clears statusAbort
        const hostInput = modal.el.querySelector<HTMLInputElement>('[data-field="ssh_host"]')!;
        hostInput.value = 'sol';
        hostInput.dispatchEvent(new Event('input', { bubbles: true }));
        modal.el.querySelector<HTMLButtonElement>('[data-action="save-profile"]')!.click();
        await flushAsync(6);
        assert.equal(statusCallCount, 5);
        assert.equal(statusSignals[3]?.aborted, true, 'profile save refreshAll() must abort superseded status poll');

        // Next 3s tick starts poll #3 (status #6) before superseded poll #2 settles
        triggerAllTicks();
        assert.equal(statusCallCount, 6, '3s poll tick after profile save refreshAll() must not be wedged');
        assert.equal(statusSignals[5]?.aborted, false);

        // Settling superseded poll #2 must not clear poll #3's controller slot or apply stale state
        poll2.resolve(
          jsonResponse({
            mode: 'remote',
            state: 'connecting',
            job_id: '54321',
            job_state: 'STALE_2',
            local_hardware: LOCAL_HW,
          }),
        );
        await flushAsync();
        triggerAllTicks();
        assert.equal(statusCallCount, 6, 'superseded poll settlement must not clobber active poll controller');

        // Resolving poll #3 delivers the fresh state
        poll3.resolve(
          jsonResponse({
            mode: 'remote',
            state: 'connecting',
            job_id: '54321',
            job_state: 'RUNNING',
            local_hardware: LOCAL_HW,
          }),
        );
        await flushAsync();
        assert.equal(observedJobStates.includes('STALE_1'), false);
        assert.equal(observedJobStates.includes('STALE_2'), false);
        assert.equal(observedJobStates[observedJobStates.length - 1], 'RUNNING');
      } finally {
        modal.destroy();
        window.setInterval = origSetInterval;
        window.clearInterval = origClearInterval;
        globalThis.fetch = origFetch;
      }
    });
  });
});
