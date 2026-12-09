import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { invalidateStatusCaches } from '../../api/coreClient';
import { withDom } from '../../test/domHarness';
import { EazySextractorToolkitModal } from '../EazySextractorToolkitModal';

const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));

describe('EazySextractorToolkitModal close aborts every request (#2792)', () => {
  it('Escape aborts the pipeline run and the env probe; a late env reply does not touch the UI', async () => {
    await withDom(async ({ window, document }) => {
      invalidateStatusCaches(); // other tests leave a coalesced /api/envs request pending
      const reqs: Array<{ url: string; signal: AbortSignal }> = [];
      const resolvers: Array<() => void> = [];
      const orig = globalThis.fetch;
      globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        reqs.push({ url, signal: init!.signal! });
        return new Promise<Response>((resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
          // Would resolve late if the request were not aborted.
          resolvers.push(() => resolve(new Response(JSON.stringify({ groups: [] }), { status: 200 })));
        });
      }) as typeof fetch;
      try {
        const modal = new EazySextractorToolkitModal() as unknown as { el: HTMLElement; open: () => void };
        document.body.appendChild(modal.el);
        modal.open();
        await tick();
        assert.ok(reqs.some((r) => r.url.endsWith('/api/envs')), 'env probe started');
        assert.ok(reqs.some((r) => r.url.endsWith('/eazy-sextractor/run')), 'pipeline run started');
        const html = modal.el.innerHTML;
        document.activeElement!.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }) as unknown as Event,
        );
        assert.equal(modal.el.getAttribute('aria-hidden'), 'true');
        assert.deepEqual(reqs.filter((r) => !r.signal.aborted).map((r) => r.url), []);
        resolvers.forEach((r) => r());
        await tick();
        assert.equal(modal.el.innerHTML, html, 'no UI update after close');
      } finally {
        globalThis.fetch = orig;
        invalidateStatusCaches();
      }
    });
  });
});
