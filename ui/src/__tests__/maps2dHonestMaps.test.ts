/**
 * Every 2D map names the object, field and settings that made it: nothing is drawn under another
 * object's name, nothing is made up while a map loads or fails, and its files say what they hold.
 */
import { decodeBinaryPayload } from '../api/binaryPayload';
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { FitsWorkspace } from '../components/FitsWorkspace';
import type { Map2DDescriptor, Observatory2DInspector, Region2D } from '../components/Observatory2DInspector';
import { mapQuantityLabel } from '../lib/fitsFieldMeta';
import { ApertureHistory, rescaleRegion } from '../lib/apertureHistory';
import type { MapRenderBody } from '../lib/mapRequest';
import { store } from '../state/store';
import { withDom } from '../test/domHarness';

const tick = (ms = 40) => new Promise((r) => setTimeout(r, ms));
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const LIMITS = {
  min_pix: 16, max_pix: 2048, methods: ['column', 'weighted', 'slice'], depositions: ['fast'], projections: ['ortho'],
  fov_units: ['rvir', 'kpc', 'pc', 'arcsec', 'arcmin'], export_formats: ['png', 'fits'], ranges: { inclination_deg: [-360, 360] },
  particle_types: [
    { id: 'gas', label: 'Gas', available: true, count: 9, fields: [] },
    { id: 'star', label: 'Stars', available: true, count: 9, fields: ['mass'] },
  ],
  capabilities: { fov_units: true, depth: true, center_shift: true, inclination_azimuth: true, export: true },
};

/** A server that can be down (`TypeError`, as fetch does), slow, or refusing. */
class Server {
  down = false;
  hold: Promise<void> | null = null;
  refuse = 0;
  unit = 'log10(cm^-2)';
  /** What the server says it mapped, when that is not the open object. */
  snapshot = '';
  renders: MapRenderBody[] = [];
  posts: Array<{ url: string; body: Record<string, unknown> }> = [];
  install(): void {
    const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json' } });
    globalThis.fetch = (async (input: unknown, init?: { body?: string | Uint8Array<ArrayBuffer> }) => {
      if (this.down) throw new TypeError('Failed to fetch');
      const url = String(input);
      const body = !init?.body ? null : typeof init.body === 'string' ? JSON.parse(init.body) : decodeBinaryPayload(init.body.buffer);
      if (body) this.posts.push({ url, body });
      if (url.endsWith('/api/maps/limits')) return json(LIMITS);
      if (url.endsWith('/api/health')) return json({ status: 'ok' });
      if (!url.endsWith('/api/maps/render')) return url.endsWith('fits-2d') ? new Response('SIMPLE') : json({}, 404);
      if (this.hold) await this.hold;
      if (this.refuse) return json({ error: 'field of view refused' }, this.refuse);
      this.renders.push(body);
      const n = body.n_pix;
      const half = body.fov_unit === 'kpc' ? body.fov_width / 2 : (body.width_rvir ?? 2) * 60;
      return json({
        width: n, height: n, values: Array.from({ length: n * n }, (_, i) => 18 + (i % 7) / 7), unit: this.unit, log: true,
        snapshot_name: this.snapshot || store.get().activeObject.name, half_extent_kpc: half, rvir_kpc: 120, depth_kpc: 20, model: 'c23-fg20', projection: 'ortho', simcode: 'GIZMO/FIRE',
      });
    }) as typeof fetch;
  }
}

type Priv = {
  currentMap: Map2DDescriptor | null;
  inspector: Observatory2DInspector;
  serverCheckMs: number;
  dropMap: unknown;
};
const priv = (fw: FitsWorkspace) => fw as unknown as Priv;
const q = <T extends HTMLElement>(fw: FitsWorkspace, slot: string) => fw.el.querySelector<T>(`[data-slot="${slot}"]`)!;
const text = (fw: FitsWorkspace, slot: string) => (q(fw, slot).textContent ?? '').replace(/\s+/g, ' ').trim();
const btn = (fw: FitsWorkspace, action: string) => fw.el.querySelector<HTMLButtonElement>(`[data-action="${action}"]`)!;
const until = async (what: () => boolean, ms = 4000) => {
  const t0 = Date.now();
  while (!what() && Date.now() - t0 < ms) await tick(15);
  assert.ok(what(), 'condition not reached');
};
const change = async (el: HTMLInputElement | HTMLSelectElement, v: string) => {
  el.value = v;
  el.dispatchEvent(new Event('change'));
  await tick();
};
const pickObject = (name: string, redshift = 0) =>
  store.selectObject({ ...store.get().activeObject, id: `native-${name}`, name, redshift, r200c: undefined, vizBaseUrl: undefined, vizManifestUrl: undefined });

const mount = async (fn: (fw: FitsWorkspace, s: Server) => Promise<void>, prep?: (s: Server) => void) =>
  withDom(async ({ document }) => {
    localStorage.clear();
    const s = new Server();
    prep?.(s);
    s.install();
    const prev = store.get().activeObject;
    pickObject('Alpha');
    const fw = new FitsWorkspace();
    priv(fw).serverCheckMs = 30;
    document.body.append(fw.el);
    fw.setActive(true);
    try {
      await fn(fw, s);
    } finally {
      fw.destroy();
      store.selectObject(prev);
    }
  });
const shown = (fw: FitsWorkspace) => priv(fw).currentMap;

describe('2D Maps: the map on screen belongs to the object on screen', () => {
  it('while the first map loads there is no map, no numbers and nothing to export', async () => {
    let open = () => {};
    await mount(async (fw, s) => {
      await tick(80);
      assert.equal(shown(fw), null, 'no stand-in map');
      assert.equal(q<HTMLInputElement>(fw, 'set-vmin').value, '');
      assert.equal(btn(fw, 'export-fits').disabled, true);
      assert.equal(btn(fw, 'export-png').disabled, true);
      assert.equal(q(fw, 'fits-empty-state').hidden, true, 'loading is not a failure');
      s.hold = null;
      open();
      await until(() => shown(fw) !== null);
      assert.equal(shown(fw)!.objectName, 'Alpha');
    }, (s) => { s.hold = new Promise((r) => { open = r; }); });
  });

  it('switching object takes the old map away at once; the new one comes under its own name', async () => {
    await mount(async (fw, s) => {
      await until(() => shown(fw) !== null);
      let open = () => {};
      s.hold = new Promise((r) => { open = r; });
      pickObject('Beta');
      assert.equal(shown(fw), null);
      assert.match(text(fw, 'fits-title'), /^Beta/);
      assert.equal(btn(fw, 'export-png').disabled, true);
      open();
      await until(() => shown(fw) !== null);
      assert.match(shown(fw)!.label, /^Beta/);
    });
  });

  it('a new setting of the same object keeps its map up, under the title it was made with', async () => {
    await mount(async (fw, s) => {
      await until(() => shown(fw) !== null);
      const old = shown(fw);
      s.hold = new Promise(() => {});
      await change(q<HTMLSelectElement>(fw, 'field-select'), 'T');
      assert.equal(shown(fw), old);
      assert.match(text(fw, 'fits-title'), /Column/);
    });
  });

  it('server gone: no map under the new name, the reason and Retry, then the right map once it answers', async () => {
    await mount(async (fw, s) => {
      await until(() => shown(fw) !== null);
      s.down = true;
      pickObject('Beta');
      await until(() => !q(fw, 'fits-empty-state').hidden);
      assert.equal(shown(fw), null);
      assert.match(text(fw, 'fits-empty-title'), /map for Beta$/);
      assert.match(text(fw, 'fits-empty-desc'), /^Maps need the local server\./);
      assert.equal(btn(fw, 'export-fits').disabled, true);
      s.down = false;
      await until(() => shown(fw) !== null);
      assert.match(shown(fw)!.label, /^Beta/);
      assert.equal(q(fw, 'fits-empty-state').hidden, true);
      assert.equal(text(fw, 'status-note'), '');
    });
  });

  it('server gone and back while the tab was closed: opening the tab asks again', async () => {
    await mount(async (fw, s) => {
      await until(() => shown(fw) !== null);
      s.down = true;
      pickObject('Beta');
      await until(() => !q(fw, 'fits-empty-state').hidden);
      fw.setActive(false);
      await tick(100);
      s.down = false;
      fw.setActive(true);
      await until(() => /^Beta/.test(shown(fw)?.label ?? ''));
    });
  });

  it('a refused request keeps the map of the same field, and removes the map of another one', async () => {
    await mount(async (fw, s) => {
      await until(() => shown(fw) !== null);
      const old = shown(fw);
      s.refuse = 422;
      await change(q<HTMLInputElement>(fw, 'depth-input'), '7');
      await until(() => text(fw, 'status-note').length > 0 && !/Computing/.test(text(fw, 'status-note')));
      assert.equal(shown(fw), old);
      await change(q<HTMLSelectElement>(fw, 'field-select'), 'T');
      await until(() => !q(fw, 'fits-empty-state').hidden);
      assert.equal(shown(fw), null);
      assert.match(text(fw, 'fits-empty-title'), /^No Temperature map for Alpha$/);
    });
  });

  it('pausing 3D Sync before the first map does not leave "Loading" up', async () => {
    await mount(async (fw) => {
      await tick(80);
      fw.toggleLiveSync();
      assert.equal(q(fw, 'fits-empty-state').hidden, false);
      assert.match(text(fw, 'fits-empty-desc'), /^Stopped\./);
    }, (s) => { s.hold = new Promise(() => {}); });
  });

  it('a local FITS file that states no scale gets none, and can still be saved', async () => {
    await mount(async (fw, s) => {
      await until(() => shown(fw) !== null);
      const card = (t: string) => t.padEnd(80);
      const head = ['SIMPLE  =                    T', 'BITPIX  =                  -32', 'NAXIS   =                    2', 'NAXIS1  =                   16', 'NAXIS2  =                   16', "BUNIT   = 'Jy/beam '", 'END'].map(card).join('').padEnd(2880);
      const buf = new Uint8Array(2880 * 2);
      buf.set(new TextEncoder().encode(head));
      new DataView(buf.buffer).setFloat32(2880, 3);
      assert.equal(await fw.loadFitsFile(new File([buf], 'plain.fits')), true);
      assert.equal(shown(fw)!.halfExtentKpc, 0);
      btn(fw, 'export-fits').click();
      await until(() => s.posts.some((p) => p.url.endsWith('fits-2d')));
      assert.equal('half_extent_kpc' in s.posts.find((p) => p.url.endsWith('fits-2d'))!.body, false, 'the server refuses 0');
    });
  });

  it('a restarted server that lost the file: its demo halo is not shown, the page says what to do', async () => {
    await mount(async (fw, s) => {
      await until(() => shown(fw) !== null);
      s.snapshot = 'demo-cgm (Milky Way Halo)';
      await change(q<HTMLSelectElement>(fw, 'field-select'), 'T');
      await until(() => !q(fw, 'fits-empty-state').hidden);
      assert.equal(shown(fw), null);
      assert.equal(text(fw, 'fits-empty-desc'), 'The server no longer has this file open. Open it again with File, Open Snapshot.');
      // the demo itself, opened by hand, is shown
      pickObject('demo-cgm (Milky Way Halo)');
      await until(() => shown(fw) !== null);
    });
  });

  it('the picture and the saved PNG name the object and the field, the PNG its settings too', async () => {
    await mount(async (fw) => {
      await until(() => shown(fw) !== null);
      const words: string[] = [];
      const proto = HTMLCanvasElement.prototype as unknown as { getContext: (...a: unknown[]) => unknown };
      const stub = proto.getContext;
      proto.getContext = function (...a: unknown[]) {
        const ctx = stub.apply(this, a) as Record<string, unknown> | null;
        if (ctx && a[0] === '2d') ctx.fillText = (t: string) => void words.push(t);
        return ctx;
      };
      try {
        const box = HTMLCanvasElement.prototype.getBoundingClientRect;
        HTMLCanvasElement.prototype.getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, top: 0, right: 900, bottom: 700, width: 900, height: 700 }) as DOMRect;
        try {
          fw.redrawCanvas();
        } finally {
          HTMLCanvasElement.prototype.getBoundingClientRect = box;
        }
        assert.ok(words.some((w) => /^Alpha .*Column/.test(w)), words.join(' / '));
        words.length = 0;
        btn(fw, 'export-png').click();
        assert.ok(words.some((w) => /Alpha.*Column/.test(w)), words.join(' / '));
        assert.ok(words.some((w) => /^Method Column, Width 240 kpc, Depth 20 kpc, Pixels 256 by 256/.test(w)), words.join(' / '));
        shown(fw)!.projectionAxis = 'xz';
        words.length = 0;
        btn(fw, 'export-png').click();
        assert.deepEqual(words.filter((w) => /^[XYZ] \(/.test(w)), ['X (kpc)', 'Z (kpc)']);
      } finally {
        proto.getContext = stub;
      }
    });
  });

  it('Blink on the map of another object leaves the sightline of this one out', async () => {
    await mount(async (fw) => {
      await until(() => shown(fw) !== null);
      pickObject('Beta');
      await until(() => shown(fw) !== null);
      const p = fw as unknown as { blinkFrameIdx: number; drawSightlineOverlay: (ctx: unknown, r: unknown) => void };
      const strokes = (): number => {
        let n = 0;
        const ctx = new Proxy({}, { get: (_t, k) => (k === 'stroke' ? () => n++ : k === 'measureText' ? () => ({ width: 10 }) : k === 'font' ? '' : () => {}), set: () => true });
        p.drawSightlineOverlay(ctx, { x: 0, y: 0, w: 400, h: 400 });
        return n;
      };
      assert.ok(strokes() > 0);
      priv(fw).inspector.isBlinking = () => true;
      p.blinkFrameIdx = 1;
      assert.equal(strokes(), 0);
    });
  });

  it('Blink on while another object loads: neither frame shows an old map', async () => {
    await mount(async (fw, s) => {
      await until(() => shown(fw) !== null);
      priv(fw).inspector.isBlinking = () => true;
      const p = fw as unknown as { blinkFrameIdx: number; getDisplayMap: () => Map2DDescriptor | null };
      p.blinkFrameIdx = 1;
      s.hold = new Promise(() => {});
      pickObject('Beta');
      assert.equal(p.getDisplayMap(), null);
    });
  });

  it('Cancel before the first map leaves a plain state, not "Loading"', async () => {
    await mount(async (fw) => {
      await tick(80);
      q<HTMLButtonElement>(fw, 'cancel-btn').click();
      assert.equal(q(fw, 'fits-empty-state').hidden, false);
      assert.match(text(fw, 'fits-empty-desc'), /^Stopped\./);
    }, (s) => { s.hold = new Promise(() => {}); });
  });
});

describe('2D Maps: names, units and numbers', () => {
  it('a column field averaged along the line of sight is called a density', async () => {
    assert.equal(mapQuantityLabel('Hydrogen Column', 'log₁₀(cm⁻³)'), 'Hydrogen Density');
    assert.equal(mapQuantityLabel('O VII (X-Ray)', 'log10(cm^-3)'), 'O VII Density');
    assert.equal(mapQuantityLabel('Gas Surface Density', 'log₁₀(M☉ kpc⁻³)'), 'Gas Density');
    assert.equal(mapQuantityLabel('Hydrogen Column', 'log₁₀(cm⁻²)'), 'Hydrogen Column');
    assert.equal(mapQuantityLabel('Temperature', 'log₁₀(K)'), 'Temperature');
    await mount(async (fw) => {
      await until(() => shown(fw) !== null);
      assert.match(shown(fw)!.fieldName!, / Density$/);
      assert.ok(shown(fw)!.label.includes(shown(fw)!.fieldName!));
    }, (s) => { s.unit = 'log10(cm^-3)'; });
  });

  it('the toolbar FITS sends object, field, code and settings apart', async () => {
    await mount(async (fw, s) => {
      await until(() => shown(fw) !== null);
      await change(q<HTMLSelectElement>(fw, 'field-select'), 'T');
      await until(() => shown(fw)?.fieldName === 'Temperature');
      btn(fw, 'export-fits').click();
      await until(() => s.posts.some((p) => p.url.endsWith('fits-2d')));
      const b = s.posts.find((p) => p.url.endsWith('fits-2d'))!.body;
      assert.equal(b.field, 'Temperature');
      assert.equal(b.object_label, 'Alpha');
      assert.equal(b.simcode, 'GIZMO/FIRE');
      const notes = b.notes as string[];
      for (const n of ['Method Density-Weighted', 'Weight mass', 'Width 240 kpc', 'Depth 20 kpc', 'Pixels 256 by 256']) assert.ok(notes.includes(n), `${n} in ${notes.join('; ')}`);
      assert.equal('ra_deg' in b, false);
    });
  });

  it('a star map names no ionisation table, whatever ion the toolbar was on', async () => {
    await mount(async (fw) => {
      await until(() => shown(fw)?.fieldName === 'Stellar mass');
      const m = shown(fw)!;
      assert.doesNotMatch(`${m.settings!.join(' ')} ${m.volumeProvenance ?? ''}`, /CLOUDY/);
      await change(q<HTMLSelectElement>(fw, 'particle-select'), 'gas');
      await until(() => shown(fw)?.fieldName !== 'Stellar mass');
      assert.match(shown(fw)!.settings!.join(' '), /CLOUDY/);
    }, () => {
      store.patch({ activeField: 'OVI' });
      localStorage.setItem('cgs.maps2d.v1', JSON.stringify({ particle: 'star', particleField: 'mass' }));
    });
  });

  it('a simulated map has no sky position: no RA and Dec, and the sky grid is off', async () => {
    await mount(async (fw) => {
      await until(() => shown(fw) !== null);
      assert.equal(priv(fw).inspector.resolveMapWcs(shown(fw)!), null);
      priv(fw).inspector.setDrawerDefaultOpen(true);
      priv(fw).inspector.redrawInspectorCanvases();
      assert.doesNotMatch(fw.el.textContent ?? '', /RA \d|Dec [+-]\d/);
      const grid = fw.el.querySelector<HTMLButtonElement>('[data-obs2d-wcs]')!;
      assert.equal(grid.disabled, true);
      assert.equal(grid.getAttribute('data-tip-title'), 'This map has no sky position');
    });
  });

  it('region numbers of a log map: no flux, sky, sum or S/N', async () => {
    await mount(async (fw) => {
      await until(() => shown(fw) !== null);
      const insp = priv(fw).inspector;
      insp.addRegion({ kind: 'circle', cx: 128, cy: 128, r: 20 });
      await tick(80);
      const stats = insp.drawerEl.querySelector('[data-obs2d-stats-card]')!.textContent!;
      assert.equal(insp.getLastPhotometry(), null);
      assert.doesNotMatch(stats, /Flux|Sky|S\/N|SNR|Sum/i);
      assert.match(stats, /Mean of log/);
    });
  });
});

describe('2D Maps: regions keep their size in kpc', () => {
  const regions: Region2D[] = [
    { kind: 'circle', cx: 100, cy: 60, r: 10 },
    { kind: 'annulus', cx: 100, cy: 60, r_inner: 5, r_outer: 10 },
    { kind: 'box', cx: 100, cy: 60, width: 8, height: 4, angle_deg: 30 },
    { kind: 'ellipse', cx: 100, cy: 60, rx: 8, ry: 4, angle_deg: 30 },
    { kind: 'polygon', vertices: [[100, 60], [110, 60], [100, 70]] },
    { kind: 'slit', x0: 100, y0: 60, x1: 110, y1: 60, width_px: 3 },
  ];
  it('every kind moves and scales, and comes back the same', () => {
    for (const r of regions) {
      const there = rescaleRegion(r, 2, -100, -50);
      assert.notDeepEqual(there, r);
      assert.deepEqual(rescaleRegion(there, 0.5, 50, 25), r, r.kind);
    }
    assert.deepEqual(rescaleRegion(regions[0], 2, -100, -50), { kind: 'circle', cx: 100, cy: 70, r: 20 });
    const h = new ApertureHistory();
    h.commit([regions[0]], 0);
    h.commit([], -1);
    h.mapRegions((r) => rescaleRegion(r, 2, 0, 0));
    assert.equal((h.undo()!.regions[0] as { r: number }).r, 20, 'undo brings back the converted size');
  });

  it('half the field of view doubles the pixels of a circle and keeps its centre in kpc', async () => {
    await mount(async (fw) => {
      await until(() => shown(fw) !== null);
      const insp = priv(fw).inspector;
      const kpc = (): number[] => {
        const c = insp.getRegions()[0] as { cx: number; cy: number; r: number };
        const m = shown(fw)!;
        const k = (2 * m.halfExtentKpc) / m.width;
        return [(c.cx - m.width / 2) * k, (c.cy - m.height / 2) * k, c.r * k].map((v) => Number(v.toFixed(6)));
      };
      insp.addRegion({ kind: 'circle', cx: 140, cy: 120, r: 10 });
      const before = kpc();
      await change(q<HTMLInputElement>(fw, 'width-input'), '1');
      await until(() => shown(fw)!.halfExtentKpc === 60);
      assert.deepEqual(kpc(), before);
      assert.equal((insp.getRegions()[0] as { r: number }).r, 20);
      insp.clearRegions();
      insp.undoRegion();
      assert.deepEqual(kpc(), before);
    });
  });
});

describe('2D Maps: typed values', () => {
  it('colour limits apply on Enter, not on each key, and a refused pair says why', async () => {
    await mount(async (fw) => {
      await until(() => shown(fw) !== null);
      const hi = q<HTMLInputElement>(fw, 'set-vmax');
      const lo = q<HTMLInputElement>(fw, 'set-vmin');
      await change(lo, '18');
      await change(hi, '21');
      assert.deepEqual(fw.getVminVmax(), [18, 21]);
      for (const v of ['3', '30']) {
        lo.value = v;
        lo.dispatchEvent(new Event('input'));
        assert.deepEqual(fw.getVminVmax(), [18, 21], `typing ${v}`);
      }
      const more = q<HTMLInputElement>(fw, 'vmin-input');
      more.value = '3';
      more.dispatchEvent(new Event('input'));
      assert.deepEqual(fw.getVminVmax(), [18, 21], 'the box under More too');
      lo.dispatchEvent(new Event('change'));
      assert.equal(lo.getAttribute('aria-invalid'), 'true');
      assert.match(text(fw, 'range-note'), /below vmax/);
      assert.deepEqual(fw.getVminVmax(), [18, 21]);
      // on to the other box: the entry stays, and the pair is taken together
      lo.dispatchEvent(new FocusEvent('blur', { relatedTarget: hi }));
      assert.equal(lo.value, '30');
      await change(hi, '40');
      assert.deepEqual(fw.getVminVmax(), [30, 40]);
      assert.equal(text(fw, 'range-note'), '');
      await change(lo, '50');
      assert.match(text(fw, 'range-note'), /below vmax/);
      q<HTMLButtonElement>(fw, 'auto-reset').click();
      assert.equal(text(fw, 'range-note'), '', 'an automatic range takes the refusal away');
    });
  });

  it('a width of 0 or less is refused, not turned into 0.01', async () => {
    await mount(async (fw, s) => {
      await until(() => shown(fw) !== null);
      const n = s.renders.length;
      const w = q<HTMLInputElement>(fw, 'width-input');
      for (const bad of ['0', '-5']) {
        await change(w, bad);
        assert.equal(w.value, '2');
        assert.equal(text(fw, 'width-note'), 'Width must be above 0');
      }
      assert.equal(s.renders.length, n);
      await change(w, '3');
      assert.equal(text(fw, 'width-note'), '');
      await change(w, '0');
      await change(q<HTMLSelectElement>(fw, 'unit-select'), 'kpc');
      assert.equal(text(fw, 'width-note'), '', 'a new unit takes the old refusal away');
    });
  });

  it('changing the width unit converts the width: same picture, there and back', async () => {
    await mount(async (fw, s) => {
      await until(() => shown(fw) !== null);
      const unit = q<HTMLSelectElement>(fw, 'unit-select');
      const w = q<HTMLInputElement>(fw, 'width-input');
      assert.equal(unit.querySelector<HTMLOptionElement>('option[value="arcsec"]')!.disabled, true, 'no angle at redshift 0');
      w.focus();
      await change(unit, 'kpc');
      assert.equal(w.value, '240');
      await until(() => s.renders.at(-1)!.fov_unit === 'kpc');
      assert.equal(s.renders.at(-1)!.fov_width, 240);
      await until(() => shown(fw)!.halfExtentKpc === 120);
      await change(unit, 'rvir');
      assert.equal(w.value, '2');
    });
  });
});
