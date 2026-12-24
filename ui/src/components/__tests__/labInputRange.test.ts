/** Lab number fields: a changed number is applied, an impossible one is refused in plain words and dims the old result. */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { withDom } from '../../test/domHarness';
import { GALPY_PRESET_IDS, GalpyToolkitModal, localGalpyPresetRequest } from '../GalpyToolkitModal';
import { VoigtfitToolkitModal } from '../VoigtfitToolkitModal';

const settle = () => new Promise((r) => setTimeout(r, 20));

async function withRunLog(path: string, fn: (runs: Array<Record<string, unknown>>) => Promise<void>): Promise<void> {
  await withDom(async () => {
    const orig = globalThis.fetch;
    const runs: Array<Record<string, unknown>> = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes(path)) runs.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({ error: 'offline in this test' }), { status: 503 });
    }) as typeof fetch;
    try {
      await fn(runs);
    } finally {
      globalThis.fetch = orig;
    }
  });
}

describe('lab number fields', () => {
  it('galpy applies a changed number without pressing Run, and refuses an impossible one', async () => {
    await withRunLog('/galpy-gala/run', async (runs) => {
      const modal = new GalpyToolkitModal();
      modal.open();
      await settle();
      const main = modal.el.querySelector<HTMLElement>('.galpy-tk-main')!;
      const error = modal.el.querySelector<HTMLElement>('#galpy-error-box')!;
      const steps = modal.el.querySelector<HTMLInputElement>('#galpy-n-steps')!;
      const type = async (value: string) => {
        steps.value = value;
        steps.dispatchEvent(new Event('change', { bubbles: true }));
        await settle();
      };
      runs.length = 0;
      await type('800');
      assert.equal(runs.length, 1);
      assert.equal(runs[0].n_steps, 800);

      for (const bad of ['-5', '', '99999999']) {
        await type(bad);
        assert.equal(runs.length, 1, `"${bad}" must not be sent`);
        assert.equal(error.textContent, 'Integration Steps must be 50 to 4000');
        assert.equal(steps.getAttribute('aria-invalid'), 'true');
        assert.ok(main.classList.contains('is-out-of-date'), 'the old orbit is dimmed');
      }
      await type('900');
      assert.equal(runs.length, 2);
      assert.equal(steps.hasAttribute('aria-invalid'), false);
      modal.close();
    });
  });

  it('galpy presets all fit the ranges of their own fields', async () => {
    await withRunLog('/galpy-gala/run', async (runs) => {
      const modal = new GalpyToolkitModal();
      modal.open();
      const preset = modal.el.querySelector<HTMLSelectElement>('#galpy-preset')!;
      for (const id of GALPY_PRESET_IDS) {
        runs.length = 0;
        preset.value = id;
        preset.dispatchEvent(new Event('change', { bubbles: true }));
        await settle();
        assert.equal(runs.length, 1, id);
        assert.equal(runs[0].n_steps, localGalpyPresetRequest(id)!.n_steps, id);
      }
      modal.close();
    });
  });

  it('VoigtFit says which number is out of range and does not fit it', async () => {
    await withRunLog('/voigtfit/run', async (runs) => {
      const modal = new VoigtfitToolkitModal();
      modal.open();
      await settle();
      const res = modal.el.querySelector<HTMLInputElement>('#vf-res')!;
      const run = modal.el.querySelector<HTMLButtonElement>('#vf-run-btn')!;
      const error = modal.el.querySelector<HTMLElement>('#vf-error')!;
      assert.equal(runs.length, 1, 'the opening preset is in range');
      res.value = '-5';
      run.click();
      await settle();
      assert.equal(runs.length, 1);
      assert.match(error.textContent!, /must be 500 to 300000$/);
      assert.ok(modal.el.querySelector('.vf-tk-main')!.classList.contains('is-out-of-date'));
      res.value = '45000';
      run.click();
      await settle();
      assert.equal(runs.length, 2);
      modal.close();
    });
  });
});
