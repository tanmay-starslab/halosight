import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  ASK_TOOL_ARGS,
  ASK_UNSUPPORTED_TOOLS,
  createAskAgentHandlers,
  type AskAgentDispatcherHost,
} from '../askAgentDispatcher';
import { store } from '../../state/store';
import { CATALOG_OBJECTS } from '../../data/catalog';
import type { HostedSightlineEntry } from '../../api/coreClient';

/** CHAT_TOOLS_JSON as the server sends it to Claude. */
function serverTools(): Array<{ name: string; input_schema: { properties?: Record<string, any> } }> {
  const rs = readFileSync(resolve(process.cwd(), '../crates/cgs-server/src/chat.rs'), 'utf8');
  const open = 'const CHAT_TOOLS_JSON: &str = r#"';
  const i = rs.indexOf(open) + open.length;
  return JSON.parse(rs.slice(i, rs.indexOf(']"#', i) + 1));
}

const ENTRIES: HostedSightlineEntry[] = [
  { id: 'face_b050_a000', orientation: 'face-on', b_kpc: 50, logN: { OVI: 14.6 }, ions: { OVI: { n_comp: 3 } } },
  { id: 'edge_b100_a090', orientation: 'edge-on', b_kpc: 100, logN: { OVI: 14.1 }, ions: { OVI: { n_comp: 1 } } },
  { id: 'face_b150_a000', orientation: 'face-on', b_kpc: 150, logN: { OVI: 13.8 } },
];

function makeHost(entries: HostedSightlineEntry[] = ENTRIES) {
  const calls = { selectObject: 0, selectHosted: [] as string[] };
  const host = {
    spectra: {
      el: {},
      getActiveAnalysisCatalogEntries: () => entries,
      hasHostedSightline: (sid: string) => entries.some((e) => e.id === sid),
      selectHostedSightline: ({ sid }: { sid?: string }) => {
        calls.selectHosted.push(sid ?? '');
        if (sid && entries.some((e) => e.id === sid)) store.selectSightline(sid);
      },
    },
    viewport: { setCameraPreset: () => {} },
    getActiveRightTab: () => 'spectra',
    setActiveRightTab: () => {},
    showToast: () => {},
  } as unknown as AskAgentDispatcherHost;
  return { host, calls };
}

describe('askAgentDispatcher matches the server tool schema', () => {
  it('every server tool and argument is applied, reported as ignored, or rejected', () => {
    for (const tool of serverTools()) {
      if (tool.name in ASK_UNSUPPORTED_TOOLS) continue;
      const spec = ASK_TOOL_ARGS[tool.name];
      assert.ok(spec, `no argument spec for server tool ${tool.name}`);
      const declared = (s: typeof spec) => [...s.applied, ...(s.ignored ?? []), ...Object.keys(s.unsupported ?? {})].sort();
      const props = tool.input_schema.properties ?? {};
      assert.deepEqual(declared(spec), Object.keys(props).sort(), `${tool.name} arguments drifted from chat.rs`);
      const nested = ASK_TOOL_ARGS[`${tool.name}.query`];
      if (props.query?.type === 'object') {
        assert.ok(nested, `${tool.name}.query has no spec`);
        assert.deepEqual(declared(nested), Object.keys(props.query.properties).sort(), `${tool.name}.query drifted`);
      }
    }
  });

  it('request_custom_ray fails with a reason instead of pretending', async () => {
    const { handleAskToolCall } = createAskAgentHandlers(makeHost().host);
    const res = await handleAskToolCall('request_custom_ray', { p0_kpc: [0, 0, 0], p1_kpc: [100, 0, 0] });
    assert.equal(res.ok, false);
    assert.match(String(res.error), /request_sightline/);
  });
});

describe('search_sightlines', () => {
  beforeEach(() => store.selectSightline(null));

  it('fails for component filters it cannot apply instead of returning unfiltered results', async () => {
    const { handleAskToolCall } = createAskAgentHandlers(makeHost().host);
    const res = await handleAskToolCall('search_sightlines', { query: { ion: 'OVI', n_min: 2, sep_kms: [50, 300] } });
    assert.equal(res.ok, false);
    assert.deepEqual(res.unsupported, ['query.sep_kms']);
    assert.equal(res.matches, undefined);
    for (const key of ['b_min', 'b_max']) {
      const r = await handleAskToolCall('search_sightlines', { query: { ion: 'OVI', [key]: 20 } });
      assert.equal(r.ok, false, key);
    }
  });

  it('applies n_min, n_max and sort n from the fitted component counts', async () => {
    const { handleAskToolCall } = createAskAgentHandlers(makeHost().host);
    const res = await handleAskToolCall('search_sightlines', { query: { ion: 'OVI', n_min: 2 } });
    assert.equal(res.ok, true);
    assert.deepEqual((res.matches as Array<{ id: string }>).map((m) => m.id), ['face_b050_a000']);
    const byN = await handleAskToolCall('search_sightlines', { query: { ion: 'OVI', n_max: 3, sort: 'n' } });
    assert.deepEqual((byN.matches as Array<{ id: string }>).map((m) => m.id), ['face_b050_a000', 'edge_b100_a090']);
    assert.equal(byN.sort_applied, 'n_comp descending');
  });

  it('fails n filters when the catalog has no component counts', async () => {
    const { handleAskToolCall } = createAskAgentHandlers(makeHost([ENTRIES[2]]).host);
    const res = await handleAskToolCall('search_sightlines', { query: { ion: 'OVI', n_min: 1 } });
    assert.equal(res.ok, false);
  });

  it('reports the applied sort, the limit cap and the total-column basis of logN', async () => {
    const { handleAskToolCall } = createAskAgentHandlers(makeHost().host);
    const res = await handleAskToolCall('search_sightlines', { query: { ion: 'OVI', logN_min: 14, sort: 'score', limit: 200 } });
    assert.equal(res.ok, true);
    assert.equal(res.sort_applied, 'logN descending');
    assert.equal(res.limit_applied, 15);
    assert.match(String(res.note), /total column/);
    assert.equal((res.matches as unknown[]).length, 2);
  });
});

describe('set_instrument', () => {
  it('clamps to the schema ranges and reports requested versus applied values', async () => {
    const { handleAskToolCall } = createAskAgentHandlers(makeHost().host);
    const res = await handleAskToolCall('set_instrument', { R: { uv: 0, xray: 1e6 }, snr: -3, vhw: 1e9 });
    assert.equal(res.ok, true);
    const sc = store.get().spectraControls;
    assert.equal(sc.rUV, 5000);
    assert.equal(sc.snr, 2);
    assert.ok(sc.rXray <= 5000, `rXray ${sc.rXray} above the schema maximum`);
    assert.ok(sc.velWindow <= 1500 && sc.velWindow > 0);
    const clamped = res.clamped as Record<string, [number, number]>;
    assert.deepEqual(clamped.rUV, [0, 5000]);
    assert.deepEqual(clamped.snr, [-3, 2]);
    assert.deepEqual(clamped.velWindow, [1e9, sc.velWindow]);
  });

  it('ignores non-finite values', async () => {
    const { handleAskToolCall } = createAskAgentHandlers(makeHost().host);
    await handleAskToolCall('set_instrument', { snr: 20 });
    const res = await handleAskToolCall('set_instrument', { snr: [Infinity], fit: true });
    assert.equal(res.ok, true);
    assert.equal(store.get().spectraControls.snr, 20);
    assert.deepEqual(res.ignored, ['snr']);
  });

  it('reports layout, ions, vc and second cases as not applied', async () => {
    const { handleAskToolCall } = createAskAgentHandlers(makeHost().host);
    const res = await handleAskToolCall('set_instrument', { R: { uv: [20000, 100000] }, layout: '2R', vc: 30 });
    assert.equal(res.ok, true);
    assert.equal(store.get().spectraControls.rUV, 20000);
    assert.deepEqual([...(res.ignored as string[])].sort(), ['R.uv[1]', 'layout', 'vc']);
    assert.match(String(res.note), /Not applied/);
    const only = await handleAskToolCall('set_instrument', { layout: '4', ions: ['OVI'] });
    assert.equal(only.ok, false);
    const malformed = await handleAskToolCall('set_instrument', { R: 20000, fit: 'yes', snr: 30 });
    assert.equal(malformed.ok, true);
    assert.deepEqual([...(malformed.ignored as string[])].sort(), ['R', 'fit']);
  });
});

describe('list_galaxies and request_sightline', () => {
  it('rejects catalog filters the object catalog does not record', async () => {
    const { handleAskToolCall } = createAskAgentHandlers(makeHost().host);
    for (const input of [{ gas_poor: true }, { spectra: 'THOR' }]) {
      const res = await handleAskToolCall('list_galaxies', input);
      assert.equal(res.ok, false, JSON.stringify(input));
    }
  });

  it('treats null filters as not set rather than unsupported', async () => {
    const { handleAskToolCall } = createAskAgentHandlers(makeHost().host);
    const list = await handleAskToolCall('list_galaxies', { gas_poor: null, spectra: null, limit: 3 });
    assert.equal(list.ok, true);
    const search = await handleAskToolCall('search_sightlines', { query: { ion: 'OVI', sep_kms: null, b_min: null } });
    assert.equal(search.ok, true);
    assert.equal(search.ignored, undefined);
  });

  it('reports seed and random orientation as not applied', async () => {
    const { handleAskToolCall } = createAskAgentHandlers(makeHost().host);
    const res = await handleAskToolCall('request_sightline', { orientation: 'random', b_kpc: 50, azimuth_deg: 0, seed: 7 });
    assert.equal(res.ok, true);
    assert.deepEqual([...(res.ignored as string[])].sort(), ['orientation=random', 'seed']);
  });
});

describe('select_galaxy and select_sightline', () => {
  it('select_galaxy with no id fails and keeps the open object', async () => {
    const { handleAskToolCall } = createAskAgentHandlers(makeHost().host);
    const before = store.get().activeObject.id;
    for (const input of [{}, { id: '' }, { id: '   ' }]) {
      const res = await handleAskToolCall('select_galaxy', input);
      assert.equal(res.ok, false);
    }
    assert.equal(store.get().activeObject.id, before);
  });

  it('select_galaxy refuses an ambiguous partial name and lists candidates', async () => {
    const { handleAskToolCall } = createAskAgentHandlers(makeHost().host);
    const letter = 'TNG';
    assert.ok(CATALOG_OBJECTS.filter((o) => o.name.toLowerCase().includes(letter.toLowerCase())).length > 1);
    const before = store.get().activeObject.id;
    const res = await handleAskToolCall('select_galaxy', { id: letter });
    assert.equal(res.ok, false);
    assert.ok(Array.isArray(res.candidates) && (res.candidates as unknown[]).length > 0);
    assert.equal(store.get().activeObject.id, before);
  });

  it('select_galaxy still opens an exact id', async () => {
    const { handleAskToolCall } = createAskAgentHandlers(makeHost().host);
    const target = CATALOG_OBJECTS[1];
    const res = await handleAskToolCall('select_galaxy', { id: target.rawId ?? target.id });
    assert.equal(res.ok, true);
    assert.equal(store.get().activeObject.id, target.id);
  });

  it('select_sightline fails for an id outside the catalog and does not touch the pane', async () => {
    const { host, calls } = makeHost();
    const { handleAskToolCall } = createAskAgentHandlers(host);
    const res = await handleAskToolCall('select_sightline', { id: 'face_b999_a000' });
    assert.equal(res.ok, false);
    assert.deepEqual(calls.selectHosted, []);
    const ok = await handleAskToolCall('select_sightline', { id: 'edge_b100_a090' });
    assert.equal(ok.ok, true);
    assert.equal(ok.selected, 'edge_b100_a090');
  });
});
