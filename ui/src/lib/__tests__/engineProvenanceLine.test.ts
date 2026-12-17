import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { withDom } from '../../test/domHarness';
import {
  buildProvenanceLine,
  installProvenanceLineHook,
  recordFromLabJob,
  type EngineProvenanceRecord,
} from '../engineProvenanceLine';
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
});
