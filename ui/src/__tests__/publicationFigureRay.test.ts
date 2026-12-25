/** The publication figure waits for its spectra and states the drawn ray; scripts cast that ray, never invented gas (UI log row 13). */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildReproducibleScriptsForContext, ExportModal, type ExportContext } from '../components/ExportModal';
import { ION_CUBE_NOTE } from '../lib/ionCubeModel';
import { withDom } from '../test/domHarness';

const base = {
  scale: 'CGM', objectId: 'cgm-488530', galaxyLabel: 'Subhalo 488530', suite: 'TNG50-1', bKpc: 108.2, rVirKpc: 246, redshift: 0,
  azimuthDeg: 84, rUV: 18000, snr: 25, bTurbKms: 5, activeTab: 'spectra',
};
const rayEnds = { p0: [10, 20, -300], p1: [40, -20, 300] };

describe('scripts for the drawn ray', () => {
  it('cast a hosted object through its own gas cells, on the drawn end points', () => {
    const { python, cli } = buildReproducibleScriptsForContext({ ...base, rayEnds, hostedBaseUrl: 'https://h/488530/' }, 'http://x');
    assert.match(python, /cgs\.hosted_raycast\(/);
    assert.match(python, /p0=\[10, 20, -300\]/);
    assert.match(python, /p1=\[40, -20, 300\]/);
    assert.doesNotMatch(python, /cast_ray\(|radial_profiles/, 'those read the server file or its procedural gas');
    assert.match(cli, /\/api\/hosted\/raycast/);
    // cgs-core SynthesisConfig: these have no default, and the server refuses a request without them
    for (const key of ['v_min_kms', 'v_max_kms', 'num_pixels', 'resolving_power', 'snr', 'noise_seed', 'run_voigt_fit']) {
      assert.ok(cli.includes(`"${key}":`), `curl ${key}`);
      assert.ok(python.includes(`"${key}": `), `python ${key}`);
    }
    assert.match(python, /"run_voigt_fit": False/);
  });

  it('cast a local file without naming an object, which would swap in procedural gas', () => {
    const { python, cli } = buildReproducibleScriptsForContext({ ...base, objectId: 'native-1', rayEnds }, 'http://x');
    assert.match(python, /cgs\.cast_ray\(\n {8}origin_kpc=\[10, 20, -300\]/);
    assert.doesNotMatch(python, /object_id/);
    assert.doesNotMatch(cli, /object_id/);
  });

  it('say what to do when no ray is drawn', () => {
    const { python, cli } = buildReproducibleScriptsForContext({ ...base, hostedBaseUrl: '' }, 'http://x');
    for (const text of [python, cli]) assert.match(text, /^# Open this sightline in Spectra first/);
  });
});

describe('publication figure', () => {
  it('waits for spectra that were never opened, then states their b', async () => {
    await withDom(async ({ document }) => {
      let drawn = false;
      const canvas = document.createElement('canvas') as unknown as HTMLCanvasElement;
      canvas.width = 10;
      canvas.height = 10;
      const getContext = (): ExportContext => ({
        ...base,
        bKpc: drawn ? 108 : 69,
        theme: 'dark',
        hostedBaseUrl: '',
        spectraReady: async () => {
          await new Promise((r) => setTimeout(r, 20));
          drawn = true;
        },
        capture3dDataUrl: async () => null,
        captureRightCanvases: () => (drawn ? [canvas] : []),
        serializeSession: () => ({}),
      });
      const modal = new ExportModal({ getContext, onImportSession: () => {} });
      document.body.appendChild(modal.el);
      const seen: Array<{ b: number; n: number }> = [];
      const inner = modal as unknown as { compositeFigure: (...a: any[]) => void };
      inner.compositeFigure = (_c, _r, _t, ctx, _i, right) => void seen.push({ b: ctx.bKpc, n: right.length });
      try {
        modal.open('figure' as never);
        await modal.refreshPreview();
        assert.deepEqual(seen.at(-1), { b: 108, n: 1 });
      } finally {
        modal.destroy();
      }
    });
  });

  it('says under the 3D view that its ions use an older model, only when they do', async () => {
    await withDom(async ({ document }) => {
      const modal = new ExportModal({ getContext: () => ({}) as ExportContext, onImportSession: () => {} });
      const canvas = document.createElement('canvas') as unknown as HTMLCanvasElement;
      const words: string[] = [];
      const ctx2d = new Proxy({}, { get: (_t, k) => (k === 'fillText' ? (s: string) => void words.push(s) : k === 'measureText' ? () => ({ width: 10 }) : () => {}), set: () => true });
      canvas.getContext = (() => ctx2d) as never;
      const draw = modal as unknown as { compositeFigure: (...a: unknown[]) => void };
      try {
        for (const note3d of [ION_CUBE_NOTE, '']) {
          words.length = 0;
          draw.compositeFigure(canvas, 1, 'dark', { ...base, note3d: () => note3d }, null, []);
          assert.ok(words.some((w) => w.startsWith('(a) 3D')), 'the figure is drawn');
          assert.equal(words.includes(ION_CUBE_NOTE), Boolean(note3d));
        }
      } finally {
        modal.destroy();
      }
    });
  });
});
