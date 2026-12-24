import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { withDom } from '../../test/domHarness';
import {
  buildProvenanceLine,
  engineModeOf,
  installProvenanceLineHook,
  isEngineProvenanceRecord,
  mountProvenanceLine,
  recordFromLabJob,
  type EngineProvenanceRecord,
  markQuantities,
  quantityNote,
} from '../engineProvenanceLine';
import { McmcSimRealToolsBar } from '../mcmcSimRealTools';
import { getToolkitRegistry } from '../toolkitRegistry';

const up = (toolkit: string): EngineProvenanceRecord => ({
  kind: 'upstream', toolkit, package: 'PyNeb', version: '1.1.32', call: 'upstream_pyneb (1.1.32)',
  run_ms: 2600, reason: null, install_group: null,
});
const pre = (toolkit: string, group: string | null): EngineProvenanceRecord => ({
  kind: 'preview', toolkit, package: null, version: null, call: 'built-in preview',
  run_ms: 40, reason: 'binary not installed.', install_group: group,
});

describe('engine provenance line', () => {
  it('builds the two sentences', () => {
    assert.equal(buildProvenanceLine(up('pyneb')), 'Ran PyNeb 1.1.32, upstream code, 2.6 s');
    assert.equal(
      buildProvenanceLine(pre('cloudy', null)),
      'Preview: built-in approximation, not the upstream package. Reason: binary not installed',
    );
  });

  it('lab jobs say upstream only with an engine step', () => {
    const job = { toolkit: 'pyneb', status: 'succeeded', created_ms: 1000, finished_ms: 4100 };
    const r = recordFromLabJob({ job, engines: [{ step: 'diag', package: 'PyNeb', version: '1.1.32' }] });
    assert.equal(buildProvenanceLine(r!), 'Ran PyNeb 1.1.32, upstream code, 3.1 s');
    assert.equal(recordFromLabJob({ job, engines: [] })!.kind, 'preview');
    assert.equal(recordFromLabJob({ job: { ...job, status: 'running' }, engines: [] }), null);
  });

  it('says what the package did not compute', () => {
    assert.equal(
      buildProvenanceLine({ ...up('pyneb'), note: 'Built-in: abundances' }),
      'Ran PyNeb 1.1.32, upstream code, 2.6 s. Built-in: abundances',
    );
    assert.equal(
      buildProvenanceLine({ ...up('trident-yt'), package: 'yt+trident', version: 'yt 4.4.4, trident 1.4.2' }),
      'Ran yt 4.4.4, trident 1.4.2, upstream code, 2.6 s',
    );
    const job = { toolkit: 'dsps', status: 'succeeded', created_ms: 0, finished_ms: 1000 };
    const line = (summary: unknown) =>
      buildProvenanceLine(recordFromLabJob({ job, summary, engines: [{ package: 'dsps', version: '0.4.8' }] })!);
    assert.equal(line({ upstream_scope: 'cosmology_dust' }), 'Ran dsps 0.4.8, upstream code, 1.0 s. Cosmology and dust curve only, no SED');
    assert.match(line({ upstream_scope: 'cosmology_sfh' }), /star formation history only, no SED$/);
    assert.match(line({ fsps_sps_executed: false }), /Model and priors only, no SED$/);
    assert.equal(line({ upstream_scope: 'sps' }), 'Ran dsps 0.4.8, upstream code, 1.0 s');
    assert.equal(line({ fsps_sps_executed: true }), 'Ran dsps 0.4.8, upstream code, 1.0 s');
  });

  it('sits inside the card when the full-screen backdrop is the dialog', async () => {
    await withDom(async ({ document }) => {
      const dlg = document.createElement('div');
      dlg.setAttribute('role', 'dialog');
      dlg.innerHTML = '<style></style><div class="gizmo-card"><header></header><div class="body"></div></div>';
      document.body.appendChild(dlg);
      const line = mountProvenanceLine(dlg, up('gizmo-fire'));
      assert.equal(line.parentElement?.className, 'gizmo-card');
      mountProvenanceLine(dlg, pre('gizmo-fire', null));
      assert.equal(document.querySelectorAll('.hs-prov-line').length, 1);
      // A dialog that is the card itself keeps the line at its own bottom.
      const card = document.createElement('div');
      card.setAttribute('role', 'dialog');
      card.innerHTML = '<header></header><div></div>';
      document.body.appendChild(card);
      assert.equal(mountProvenanceLine(card, up('cloudy')).parentElement, card);
    });
  });

  it('says at each label what the package did not compute or defines differently', async () => {
    await withDom(async ({ document }) => {
      const root = document.createElement('div');
      root.innerHTML = '<h3 data-quantity="mah_track">Merger history</h3><i data-quantity="ew">W</i><b data-quantity="r_vir">R</b>';
      const text = (): string => Array.from(root.children).map((c) => c.textContent).join('; ');
      const answer = { builtin_quantities: { mah_track: 'merger history' }, conventions: { ew: 'thermal widths' } };
      markQuantities(root, answer);
      markQuantities(root, answer);
      assert.equal(text(), 'Merger history (built-in); W (thermal widths); R');
      markQuantities(root, {});
      assert.equal(text(), 'Merger history; W; R', 'a preview is labelled once, by the badge');
      assert.equal(quantityNote(null, 'ew'), '');
    });
  });

  it('gives the header badge and the exports the same engine as the line', async () => {
    assert.equal(engineModeOf({ engine_provenance: up('colossus') }), 'upstream');
    assert.equal(engineModeOf({ engine_provenance: pre('colossus', null), engine_used: 'upstream_x' }), 'analytical_preview');
    assert.equal(engineModeOf({}), 'analytical_preview');
    await withDom(async ({ window, document }) => {
      const w = window as unknown as Window & typeof globalThis;
      let next = { ...up('galfit'), package: 'statmorph', version: '0.7.3', note: 'Built-in: colours' } as EngineProvenanceRecord;
      w.fetch = (async () => new Response(JSON.stringify({ engine_provenance: next }), { status: 200 })) as typeof fetch;
      installProvenanceLineHook(w);
      const labels: string[] = [];
      const bar = new McmcSimRealToolsBar({
        toolkit: 'galfit', envGroup: 'sed', upstreamLabel: 'statmorph', acceptExtensions: ['.fits'], uploadHint: 'FITS',
        getParams: () => ({}), getScriptExport: () => null, getJsonExport: () => null, getCsvExport: () => null,
        onStatusChanged: (_mode, label) => labels.push(label),
      });
      document.body.appendChild(bar.el);
      const badge = () => bar.el.querySelector('[data-rt-badge]')!.textContent!;
      assert.match(badge(), /^Analytical Preview/);
      await w.fetch('/api/toolkits/galfit/run');
      assert.equal(badge(), 'Upstream (statmorph 0.7.3)');
      assert.equal(bar.getEngineMode(), 'upstream');
      assert.equal(bar.getProvenance().engine_label, 'Upstream (statmorph 0.7.3). Built-in: colours', 'exports say what was built in');
      assert.equal(labels.at(-1), 'Upstream (statmorph 0.7.3)');
      bar.clearUpstreamResult();
      assert.equal(badge(), 'Upstream (statmorph 0.7.3)', 'the plain Run used upstream, so the badge stays');
      await w.fetch('/api/toolkits/swift/run');
      assert.equal(badge(), 'Upstream (statmorph 0.7.3)', "another lab's run is not this bar's");
      next = pre('galfit', null);
      await w.fetch('/api/toolkits/galfit/run');
      assert.match(badge(), /^Analytical Preview/);
      bar.dispose();
    });
  });

  it('comes back after the lab rebuilds its dialog, and follows every Run Upstream route', async () => {
    await withDom(async ({ window, document }) => {
      const w = window as unknown as Window & typeof globalThis;
      let next: EngineProvenanceRecord = up('linetools');
      w.fetch = (async () =>
        new Response(JSON.stringify({ engine_mode: 'upstream', engine_provenance: next }), { status: 200 })) as typeof fetch;
      installProvenanceLineHook(w);
      const host = document.createElement('div');
      host.className = 'lt-tk-backdrop';
      const html = '<div class="lt-tk-dialog" role="dialog"><div><button>Run</button></div><div></div></div>';
      host.innerHTML = html;
      document.body.appendChild(host);
      // Nothing is focused on open, and the dialog is rebuilt while the run is in flight.
      const pending = w.fetch('/api/toolkits/linetools/run', { method: 'POST' });
      host.innerHTML = html;
      await pending;
      assert.ok(host.querySelector('.hs-prov-line'), 'line after a rebuild during the run');
      host.innerHTML = html;
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(host.querySelectorAll('[role="dialog"] > .hs-prov-line').length, 1);
      // Then the new dialog rebuilds its own content.
      host.querySelector('[role="dialog"]')!.innerHTML = '<div><button>Run</button></div><div></div>';
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(host.querySelectorAll('[role="dialog"] > .hs-prov-line').length, 1);
      for (const [i, route] of [
        '/api/wave3d/upstream-run', '/api/mcmc-sim/upstream-run', '/api/upstream-sed/run',
        '/api/upstream-dynamics/run', '/api/upstream-spec/run-step', '/api/toolkits/linetools/upstream',
      ].entries()) {
        next = { ...up('linetools'), run_ms: 1000 * (i + 1) };
        host.querySelector('button')!.focus();
        await w.fetch(route, { method: 'POST' });
        const line = host.querySelector('.hs-prov-line');
        assert.equal(line!.textContent, `Ran PyNeb 1.1.32, upstream code, ${i + 1}.0 s`, route);
      }
    });
  });

  it('never calls a preview upstream and has no dot or pipe separators', () => {
    const t = buildProvenanceLine(pre('x', null));
    assert.ok(!/upstream code/.test(t));
    assert.ok(!/[|\u00b7\u2022]/.test(t));
  });

  it('renders the line in the modal of every registered toolkit', async () => {
    const ids = getToolkitRegistry().map((s) => s.id);
    assert.ok(ids.length >= 46, `registry has ${ids.length} toolkits`);
    await withDom(async ({ window, document }) => {
      let next: EngineProvenanceRecord | null = null;
      const w = window as unknown as Window & typeof globalThis;
      w.fetch = (async () =>
        new Response(JSON.stringify({ engine_used: 'x', engine_provenance: next }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })) as typeof fetch;
      installProvenanceLineHook(w);
      for (const id of ids) {
        for (const rec of [up(id), pre(id, 'cgm')]) {
          next = rec;
          const dlg = document.createElement('div');
          dlg.setAttribute('role', 'dialog');
          const btn = document.createElement('button');
          dlg.appendChild(btn);
          document.body.appendChild(dlg);
          btn.focus();
          await w.fetch(`/api/toolkits/${id}/run`, { method: 'POST', body: '{}' });
          const line = dlg.querySelector('.hs-prov-line');
          assert.ok(line, `${id} ${rec.kind}: line mounted`);
          assert.equal(line!.getAttribute('data-kind'), rec.kind);
          assert.equal(line!.querySelectorAll('button').length, rec.kind === 'preview' ? 1 : 0);
          assert.ok(line!.textContent!.startsWith(rec.kind === 'upstream' ? 'Ran ' : 'Preview: '));
          await w.fetch(`/api/toolkits/${id}/run`, { method: 'POST', body: '{}' });
          assert.equal(dlg.querySelectorAll('.hs-prov-line').length, 1, `${id}: one line, replaced`);
          dlg.remove();
        }
      }
    });
  });

  it('hardens recordFromLabJob against missing, malformed, non-finite, and whitespace fields', () => {
    assert.equal(recordFromLabJob(null), null);
    assert.equal(recordFromLabJob([]), null);
    assert.equal(recordFromLabJob({ job: { status: 'succeeded', toolkit: '   ' } }), null);
    assert.equal(recordFromLabJob(Object.create({ job: { status: 'succeeded', toolkit: 'pyneb' } })), null);

    // Non-finite or missing timestamps become 0 ms instead of NaN
    const nanTimes = recordFromLabJob({
      job: { toolkit: 'pyneb', status: 'succeeded', created_ms: Number.NaN, finished_ms: 4000 },
      engines: [{ package: '   ' }, { step: 'diag', package: 'PyNeb\r\n', version: '  1.1.32  ' }],
    });
    assert.ok(nanTimes);
    assert.equal(nanTimes.kind, 'upstream');
    assert.equal(nanTimes.package, 'PyNeb');
    assert.equal(nanTimes.version, '1.1.32');
    assert.equal(nanTimes.run_ms, 0);
    assert.equal(buildProvenanceLine(nanTimes), 'Ran PyNeb 1.1.32, upstream code, 0.0 s');

    // Non-array engines or non-string package stay preview
    const nonArray = recordFromLabJob({
      job: { toolkit: 'pyneb', status: 'succeeded', created_ms: 100, finished_ms: 600 },
      engines: 'PyNeb',
    });
    assert.equal(nonArray?.kind, 'preview');
    assert.equal(nonArray?.run_ms, 500);

    const nonStringPkg = recordFromLabJob({
      job: { toolkit: 'pyneb', status: 'succeeded', created_ms: 100, finished_ms: 600 },
      engines: [{ package: 123 }],
    });
    assert.equal(nonStringPkg?.kind, 'preview');
  });

  it('validates isEngineProvenanceRecord prototype-safely and rejects non-finite run_ms', () => {
    const base = { kind: 'upstream', toolkit: 'pyneb', package: 'PyNeb', version: '1.1.32', call: 'pyneb', run_ms: 10, reason: null, install_group: null };
    assert.equal(isEngineProvenanceRecord(base), true);
    assert.equal(isEngineProvenanceRecord({ kind: 'preview', toolkit: 'pyneb', call: 'built-in', run_ms: 0 }), true);
    assert.equal(isEngineProvenanceRecord(Object.create(base)), false);
    assert.equal(isEngineProvenanceRecord([]), false);
    assert.equal(isEngineProvenanceRecord({ ...base, run_ms: Number.NaN }), false);
    assert.equal(isEngineProvenanceRecord({ ...base, run_ms: Number.POSITIVE_INFINITY }), false);
    assert.equal(isEngineProvenanceRecord({ ...base, toolkit: '   ' }), false);
    assert.equal(isEngineProvenanceRecord({ ...base, package: 42 }), false);
    assert.equal(isEngineProvenanceRecord({ ...base, install_group: {} }), false);
  });

  it('sanitizes control chars, separators, blank reasons, and non-finite durations in buildProvenanceLine', () => {
    const upstreamBlankPkg: EngineProvenanceRecord = {
      kind: 'upstream', toolkit: 'pyneb', package: '   ', version: '  ', call: 'x', run_ms: Number.NaN, reason: null, install_group: null,
    };
    assert.equal(buildProvenanceLine(upstreamBlankPkg), 'Ran PyNeb, upstream code, 0.0 s');

    const longRun: EngineProvenanceRecord = {
      kind: 'upstream', toolkit: 'pyneb', package: 'PyNeb', version: '1.1', call: 'x', run_ms: 12345, reason: null, install_group: null,
    };
    assert.equal(buildProvenanceLine(longRun), 'Ran PyNeb 1.1, upstream code, 12 s');

    const blankReason: EngineProvenanceRecord = {
      kind: 'preview', toolkit: 'cloudy', package: null, version: null, call: 'built-in preview', run_ms: 0, reason: '  ...  ', install_group: null,
    };
    assert.equal(
      buildProvenanceLine(blankReason),
      'Preview: built-in approximation, not the upstream package. Reason: no reason given',
    );

    const noisyReason: EngineProvenanceRecord = {
      kind: 'preview', toolkit: 'cloudy', package: null, version: null, call: 'built-in preview', run_ms: 0,
      reason: 'line1\r\nline2 | extra \u00b7 dot \u2022 bullet...', install_group: null,
    };
    const rendered = buildProvenanceLine(noisyReason);
    assert.equal(
      rendered,
      'Preview: built-in approximation, not the upstream package. Reason: line1 line2 extra dot bullet',
    );
    assert.ok(!/[|\u00b7\u2022\r\n]/.test(rendered));
  });

  it('prevents HTML injection, validates install_group, and handles rejected env installs in mountProvenanceLine', async () => {
    await withDom(async ({ window, document }) => {
      const w = window as unknown as Window & typeof globalThis;
      const dlg = document.createElement('div');
      dlg.setAttribute('role', 'dialog');
      document.body.appendChild(dlg);

      const xssRec: EngineProvenanceRecord = {
        kind: 'preview',
        toolkit: 'pyneb',
        package: null,
        version: null,
        call: 'built-in preview',
        run_ms: 10,
        reason: '<script>alert(1)</script><img src=x onerror=alert(2)>',
        install_group: '../bad<script>',
      };
      const line = mountProvenanceLine(dlg, xssRec);
      assert.equal(line.querySelector('script'), null);
      assert.equal(line.querySelector('img'), null);
      assert.equal(line.querySelector('button'), null, 'unsafe install_group must not render install button');

      // Valid install_group renders button and recovers cleanly when install fetch rejects
      w.fetch = (async () => {
        throw new Error('offline');
      }) as typeof fetch;
      const prevFetch = globalThis.fetch;
      globalThis.fetch = w.fetch;
      try {
        const installRec: EngineProvenanceRecord = {
          kind: 'preview',
          toolkit: 'pyneb',
          package: null,
          version: null,
          call: 'built-in preview',
          run_ms: 10,
          reason: 'missing env',
          install_group: 'cgm',
        };
        const mounted = mountProvenanceLine(dlg, installRec);
        const btn = mounted.querySelector('button')!;
        assert.ok(btn);
        btn.click();
        await new Promise((r) => setTimeout(r, 25));
        assert.equal(btn.disabled, false);
        assert.ok(btn.textContent?.startsWith('Install failed:'));
      } finally {
        globalThis.fetch = prevFetch;
        dlg.remove();
      }
    });
  });

  it('distinguishes toolkit /run URLs containing job query strings and ignores inherited engine_provenance', async () => {
    await withDom(async ({ window, document }) => {
      const w = window as unknown as Window & typeof globalThis;
      let nextBody: unknown = null;
      let nextStatus = 200;
      w.fetch = (async () =>
        new Response(JSON.stringify(nextBody), {
          status: nextStatus,
          headers: { 'content-type': 'application/json' },
        })) as typeof fetch;
      installProvenanceLineHook(w);

      const dlg = document.createElement('div');
      dlg.setAttribute('role', 'dialog');
      const focusTarget = document.createElement('button');
      dlg.appendChild(focusTarget);
      document.body.appendChild(dlg);
      focusTarget.focus();

      // Inherited/non-own engine_provenance must be ignored
      const protoWin = {
        document,
        fetch: async () => ({
          ok: true,
          clone: () => ({
            json: async () => Object.create({ engine_provenance: up('pyneb') }),
          }),
        }),
      } as unknown as Window & typeof globalThis;
      installProvenanceLineHook(protoWin);
      await protoWin.fetch('/api/toolkits/pyneb/run', { method: 'POST', body: '{}' });
      assert.equal(dlg.querySelector('.hs-prov-line'), null);

      // Non-2xx response must not mount
      nextStatus = 500;
      nextBody = { engine_provenance: up('pyneb') };
      await w.fetch('/api/toolkits/pyneb/run', { method: 'POST', body: '{}' });
      assert.equal(dlg.querySelector('.hs-prov-line'), null);

      // Toolkit /run URL with /api/labs/jobs/ inside query string must still parse engine_provenance
      nextStatus = 200;
      nextBody = { engine_provenance: up('pyneb') };
      await w.fetch('/api/toolkits/pyneb/run?next=/api/labs/jobs/abc123', { method: 'POST', body: '{}' });
      const line = dlg.querySelector('.hs-prov-line');
      assert.ok(line);
      assert.equal(line?.getAttribute('data-kind'), 'upstream');

      // Lab job URL via URL object mounts preview when engines is empty
      nextBody = { job: { toolkit: 'cloudy', status: 'succeeded', created_ms: 100, finished_ms: 200 }, engines: [] };
      await w.fetch(new URL('http://localhost/api/labs/jobs/job_1'));
      assert.equal(dlg.querySelector('.hs-prov-line')?.getAttribute('data-kind'), 'preview');

      // Lab job URL whose query string mentions a toolkit /run URL must still match JOB_URL
      nextBody = { job: { toolkit: 'pyneb', status: 'succeeded', created_ms: 100, finished_ms: 200 }, engines: [{ package: 'PyNeb', version: '1.1.32' }] };
      await w.fetch('/api/labs/jobs/job_1?ref=/api/toolkits/pyneb/run');
      assert.equal(dlg.querySelector('.hs-prov-line')?.getAttribute('data-kind'), 'upstream');
      assert.equal(dlg.querySelector('.hs-prov-line')?.getAttribute('data-toolkit'), 'pyneb');

      // Lab job URL whose fragment mentions a toolkit /run URL must still match JOB_URL
      nextBody = { job: { toolkit: 'cloudy', status: 'succeeded', created_ms: 100, finished_ms: 300 }, engines: [] };
      await w.fetch('/api/labs/jobs/job_2#/api/toolkits/cloudy/run');
      assert.equal(dlg.querySelector('.hs-prov-line')?.getAttribute('data-kind'), 'preview');
      assert.equal(dlg.querySelector('.hs-prov-line')?.getAttribute('data-toolkit'), 'cloudy');

      // Unrelated endpoint with /api/toolkits/.../run in query string must NOT mount provenance
      // (a fresh dialog: the first one puts its line back when it is removed).
      dlg.remove();
      const other = document.createElement('div');
      other.setAttribute('role', 'dialog');
      document.body.appendChild(other);
      nextBody = { engine_provenance: up('pyneb') };
      await w.fetch('/api/other?next=/api/toolkits/pyneb/run', { method: 'POST', body: '{}' });
      assert.equal(other.querySelector('.hs-prov-line'), null);

      // Calling installProvenanceLineHook with no fetch is a safe no-op
      assert.doesNotThrow(() => installProvenanceLineHook({} as Window & typeof globalThis));
      other.remove();
    });
  });

  it('puts the line in the lab on screen, not in a closed one, when nothing has focus', async () => {
    await withDom(async ({ window, document }) => {
      const w = window as unknown as Window & typeof globalThis;
      w.fetch = (async () => new Response(JSON.stringify({ engine_provenance: pre('lenstronomy', null) }))) as typeof fetch;
      installProvenanceLineHook(w);
      const [open, closed] = [true, false].map((shown) => {
        const d = document.createElement('div');
        d.setAttribute('role', 'dialog');
        d.checkVisibility = () => shown;
        return document.body.appendChild(d);
      });
      (document.activeElement as HTMLElement | null)?.blur?.();
      await w.fetch('/api/toolkits/lenstronomy/run', { method: 'POST' });
      assert.ok(open.querySelector('.hs-prov-line'));
      assert.equal(closed.querySelector('.hs-prov-line'), null);
      open.remove();
      closed.remove();
    });
  });

  it('says a kept result is old when a run fails, until a run works again', async () => {
    await withDom(async ({ window, document }) => {
      const w = window as unknown as Window & typeof globalThis;
      const answers: Array<() => Promise<Response>> = [];
      w.fetch = (() => answers.shift()!()) as typeof fetch;
      const good = async () => new Response(JSON.stringify({ engine_provenance: pre('lenstronomy', null) }), { status: 200 });
      const lost = async (): Promise<Response> => { throw new TypeError('Failed to fetch'); };
      installProvenanceLineHook(w);
      const dlg = document.createElement('div');
      dlg.setAttribute('role', 'dialog');
      dlg.innerHTML = '<button>Run</button><button>Export CSV</button><button>run_x.py</button><button>Upload CSV</button><button role="tab">Export</button><button disabled>Copy</button>';
      const held = () => Array.from(dlg.querySelectorAll('button')).filter((b) => b.disabled).map((b) => b.textContent);
      document.body.appendChild(dlg);
      dlg.querySelector('button')!.focus();
      const run = (answer: () => Promise<Response>) => {
        answers.push(answer);
        return w.fetch('/api/toolkits/lenstronomy/run', { method: 'POST' }).catch(() => null);
      };
      const old = () => dlg.classList.contains('hs-last-run-failed');
      const text = () => dlg.querySelector('.hs-prov-line')?.textContent ?? '';

      await run(lost);
      assert.equal(old(), false, 'nothing shown yet, nothing to mark');
      await run(good);
      assert.match(text(), /^Preview/);
      await run(lost);
      assert.equal(old(), true);
      assert.match(text(), /last run failed.*earlier run, so it cannot be saved/);
      await new Promise((r) => setTimeout(r, 5));
      assert.deepEqual(held(), ['Export CSV', 'run_x.py', 'Copy']);
      dlg.querySelector('.hs-prov-line')!.remove(); // the lab redraws itself
      await new Promise((r) => setTimeout(r, 20));
      assert.match(text(), /last run failed/, 'the redraw does not bring the good line back');
      await run(good);
      assert.deepEqual(held(), ['Copy'], 'only the buttons held here come back');
      assert.equal(old(), false);
      assert.match(text(), /^Preview/);
      await run(async () => new Response('{}', { status: 400 }));
      assert.equal(old(), true, 'refused by the server');
      await run(good);
      await run(async () => { throw Object.assign(new Error('x'), { name: 'AbortError' }); });
      assert.equal(old(), false, 'a replaced run is not a failed run');
      let drop = (): void => undefined;
      const slow = run(() => new Promise((_, no) => { drop = () => no(new TypeError('late')); }));
      await run(good);
      drop();
      await slow;
      assert.equal(old(), false, 'a late failure does not mark the newer result');
      dlg.remove();
    });
  });
});
