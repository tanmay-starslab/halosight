/** The Analysis map is of the named object's own cells: never the server's demo halo, never the last object's map. */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { withDom } from '../../test/domHarness';
import { MapPanel, type MapPanelUpdate } from '../MapPanel';

const HOSTED: MapPanelUpdate = { objectId: 'cgm-488530', scale: 'CGM', gas: 'hosted', lastSource: 'hf-cloud', theme: 'dark', model: 'c23-fg20' };
const MAP = {
  snapshot_name: 'cgm-488530', field: 'nH', unit: 'cm^-2', log: true, width: 2, height: 2,
  half_extent_kpc: 200, p5: 18, p99: 21, values: [18, 19, 20, 21],
};
type Inner = { data: unknown; error: string | null };
const tick = () => new Promise((r) => setTimeout(r, 20));

async function withPanel(answer: () => Response, fn: (panel: MapPanel, inner: Inner, bodies: any[]) => Promise<void>): Promise<void> {
  await withDom(async () => {
    const real = globalThis.fetch;
    const bodies: any[] = [];
    globalThis.fetch = (async (_u: unknown, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)));
      return answer();
    }) as typeof fetch;
    const panel = new MapPanel();
    const inner = panel as unknown as Inner & { rasterize: () => unknown };
    inner.rasterize = () => ({});
    try {
      panel.setVisible(true);
      await fn(panel, inner, bodies);
    } finally {
      panel.destroy();
      globalThis.fetch = real;
    }
  });
}

describe('Analysis map', () => {
  it('asks for the hosted object by name, and an opened file as it is', async () => {
    await withPanel(() => Response.json(MAP), async (panel, inner, bodies) => {
      panel.update(HOSTED);
      await tick();
      assert.equal(bodies[0].source, 'hosted_cells');
      assert.equal(bodies[0].object_id, 'cgm-488530');
      assert.ok(inner.data);
      panel.update({ ...HOSTED, objectId: 'native-1', gas: 'file' });
      assert.equal(inner.data, null, 'the last object is off the screen before the answer');
      await tick();
      assert.equal(bodies[1].source, undefined);
    });
  });

  it('refuses the demo halo under another name, and shows it for a demo', async () => {
    await withPanel(() => Response.json({ ...MAP, snapshot_name: 'demo-cgm (TNG50-like Milky Way Halo)' }), async (panel, inner) => {
      panel.update({ ...HOSTED, objectId: 'native-1', gas: 'file' });
      await tick();
      assert.equal(inner.data, null);
      assert.match(inner.error ?? '', /no longer holds this file/);
      panel.update({ ...HOSTED, objectId: 'native-2', gas: 'demo' });
      await tick();
      assert.ok(inner.data);
    });
  });

  it('says where to get cells that are not downloaded', async () => {
    await withPanel(() => Response.json({ error: 'use_jobs' }, { status: 409 }), async (panel, inner) => {
      panel.update(HOSTED);
      await tick();
      assert.equal(inner.data, null);
      assert.match(inner.error ?? '', /Open 2D Maps/);
    });
  });
});
