import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ArepoSublinkToolkitModal } from '../ArepoSublinkToolkitModal';
import { RascasToolkitModal } from '../RascasToolkitModal';
import { TridentYtToolkitModal } from '../TridentYtToolkitModal';
import { withDom } from '../../test/domHarness';

const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));
const noopCtx = new Proxy({}, { get: (_t, k) => (k === 'measureText' ? () => ({ width: 1 }) : () => {}), set: () => true });

async function withFetch(impl: (url: string) => Response | Promise<Response>, fn: () => Promise<void>) {
  const orig = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => impl(String(input))) as typeof fetch;
  const origCtx = HTMLCanvasElement.prototype.getContext;
  (HTMLCanvasElement.prototype as unknown as { getContext: () => unknown }).getContext = () => noopCtx;
  try {
    await fn();
  } finally {
    globalThis.fetch = orig;
    HTMLCanvasElement.prototype.getContext = origCtx;
  }
}

const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });

describe('flagship modal honesty (#2779)', () => {
  it('Arepo footer claims conservation only after a run that verified it; error fills the body', async () => {
    await withDom(async () => {
      let mode: 'fail' | 'ok' | 'drift' = 'fail';
      const summary = (mass: number) => ({
        r200_kpc: 200, e_kin_total_erg: 1e58, f_gas_final: 0.2, mass_fraction_sum: mass, volume_fraction_sum: 1,
      });
      await withFetch((url) => {
        if (url.endsWith('/run')) {
          if (mode === 'fail') return new Response('solver exploded', { status: 500 });
          return json({ summary: summary(mode === 'ok' ? 1 : 1.01), mergers: [], mpb_track: [], preset_id: 'x' });
        }
        return json({});
      }, async () => {
        const modal = new ArepoSublinkToolkitModal();
        document.body.appendChild(modal.el);
        const foot = () => modal.el.querySelector('[data-role="conservation-status"]')!.textContent ?? '';
        assert.doesNotMatch(foot(), /conservation|conserved|sum to 1/i, 'before any run');
        modal.open();
        await tick();
        assert.doesNotMatch(foot(), /verified|sum to 1/i, 'after a failed run');
        assert.match(modal.el.querySelector('[data-role="run-error"]')?.textContent ?? '', /solver exploded/);
        mode = 'drift';
        (modal as unknown as { runModel(): Promise<void> }).runModel();
        await tick();
        assert.doesNotMatch(foot(), /sum to 1/, 'fractions that do not sum to 1');
        mode = 'ok';
        (modal as unknown as { runModel(): Promise<void> }).runModel();
        await tick();
        assert.match(foot(), /sum to 1/, 'verified run');
        modal.close();
      });
    });
  });

  it('Trident shows a readable message for a non-JSON error body, never the parser error', async () => {
    await withDom(async () => {
      await withFetch((url) => (url.endsWith('/run') ? new Response('<html>502 Bad Gateway</html>', { status: 502 }) : json({})), async () => {
        const modal = new TridentYtToolkitModal();
        document.body.appendChild(modal.el);
        modal.open();
        await tick(60);
        const err = modal.el.querySelector('.tyt-error')?.textContent ?? '';
        assert.match(err, /HTTP 502/);
        assert.doesNotMatch(err, /JSON|Unexpected token/i);
        modal.close();
      });
    });
  });

  it('RASCAS: Close is not focused on open, labels use subscripts, a late failure keeps the newer run placeholders', async () => {
    await withDom(async () => {
      let release!: (v: unknown) => void;
      const late = new Promise((r) => (release = r));
      let n = 0;
      await withFetch((url) => {
        if (!url.endsWith('/rascas/run')) return json({});
        n += 1;
        if (n === 1) return { ok: false, status: 500, json: () => late } as unknown as Response;
        return new Promise<Response>(() => {}); // run 2 stays pending
      }, async () => {
        const modal = new RascasToolkitModal();
        document.body.appendChild(modal.el);
        await modal.open();
        await tick();
        const root = document.body;
        assert.notEqual(document.activeElement?.getAttribute('data-action'), 'close');
        const labels = Array.from(root.querySelectorAll('label')).map((l) => l.innerHTML).join('\n');
        assert.doesNotMatch(labels.replace(/<span[^>]*>.*?<\/span>/g, ''), /[A-Za-zτ]_[a-z]/, 'raw underscore in label');
        assert.match(labels, /N<sub>HI<\/sub>/);
        root.querySelector<HTMLElement>('[data-action="run"]')!.click(); // run 2
        await tick();
        const kpis = () => root.querySelector('[data-role="kpis"]')!.innerHTML;
        assert.notEqual(kpis(), '', 'run 2 placeholders present');
        release({ error: 'old failure' });
        await tick();
        assert.notEqual(kpis(), '', 'late failure must not clear run 2 placeholders');
        assert.doesNotMatch(root.querySelector('[data-role="error"]')?.textContent ?? '', /old failure/);
        modal.close();
      });
    });
  });
});
