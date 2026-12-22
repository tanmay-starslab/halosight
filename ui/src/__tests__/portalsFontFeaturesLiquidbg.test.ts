import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
// @ts-expect-error - untyped portal ES module has no .d.ts file
import { CM_GLYPHS, getCMGlyph } from '../../../portals/shared/js/cm_font.js';
import { setupDom } from '../test/domHarness';

const REPO_ROOT = resolve(process.cwd(), '..');
const SHARED_JS = join(REPO_ROOT, 'portals/shared/js');

const flushMicrotasks = async (turns = 8): Promise<void> => {
  for (let i = 0; i < turns; i++) await Promise.resolve();
};

const waitMs = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

interface HistoryApi {
  reset: (s?: unknown) => void;
  push: (s: unknown) => boolean;
  undo: () => unknown;
  redo: () => unknown;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly current: unknown;
  readonly size: number;
}

interface FeaturesHandle {
  copyLink: () => Promise<boolean>;
  random: () => string | null;
  undo: () => boolean;
  redo: () => boolean;
  exportSpectra: () => string | null;
  exportFits: () => string | null;
  history: HistoryApi;
  destroy: () => void;
}

interface FeaturesModule {
  createHistory: (opts?: unknown) => HistoryApi;
  keyAction: (ev: unknown, where?: string) => string | null;
  pickRandom: (list: unknown, current?: unknown, rnd?: unknown) => string | null;
  csvCell: (x: unknown, d?: unknown) => string;
  spectraCSV: (opts?: unknown) => string;
  fitCSV: (opts?: unknown) => string;
  initFeatures: (ctx?: unknown) => FeaturesHandle | null;
}

interface LiquidBgState {
  mode: string;
  running: boolean;
  visible: boolean;
  slow: boolean;
  slowMs: number;
  paused: string[];
  fps: number;
  frames: number;
  theme: string | null;
  w: number;
  h: number;
  scale: number;
  lite: boolean;
  lost: boolean;
  destroyed: boolean;
}

interface LiquidBgHandle {
  pause: (reason?: string) => void;
  resume: (reason?: string) => void;
  destroy: () => void;
  state: () => LiquidBgState;
  kick: () => void;
  canvas: HTMLCanvasElement;
}

interface LiquidBgModule {
  hexRGB: (h: unknown) => number[];
  PALETTES: Record<string, Record<string, unknown>>;
  gpuLite: () => boolean;
  bgOff: () => boolean;
  initLiquidBg: (opts?: unknown) => LiquidBgHandle | null;
}

let importSeq = 0;
async function loadShared<T>(file: string): Promise<T> {
  const url = `${pathToFileURL(join(SHARED_JS, file)).href}?test=${Date.now()}-${++importSeq}`;
  return (await import(url)) as T;
}

function createFakeGl(overrides: Record<string, unknown> = {}) {
  const state = {
    lost: false,
    draws: 0,
    deletedBuffers: 0,
    deletedPrograms: 0,
    deletedShaders: 0,
    lostContextCalls: 0,
    viewports: [] as Array<[number, number, number, number]>,
    uniform4fCalls: [] as Array<[unknown, number, number, number, number]>,
    uniform3fvCalls: [] as Array<[unknown, unknown]>,
    uniform1fCalls: [] as Array<[unknown, number]>,
    shaderSeq: 0,
  };
  const gl: Record<string, unknown> = {
    VERTEX_SHADER: 0x8b31,
    FRAGMENT_SHADER: 0x8b30,
    COMPILE_STATUS: 0x8b81,
    LINK_STATUS: 0x8b82,
    ARRAY_BUFFER: 0x8892,
    STATIC_DRAW: 0x88e4,
    FLOAT: 0x1406,
    TRIANGLES: 0x0004,
    isContextLost: () => state.lost,
    createShader: (type: number) => ({ type, id: ++state.shaderSeq }),
    shaderSource: () => {},
    compileShader: () => {},
    getShaderParameter: () => true,
    getShaderInfoLog: () => '',
    deleteShader: () => {
      state.deletedShaders++;
    },
    createProgram: () => ({ id: 1 }),
    attachShader: () => {},
    linkProgram: () => {},
    getProgramParameter: () => true,
    getProgramInfoLog: () => '',
    deleteProgram: () => {
      state.deletedPrograms++;
    },
    useProgram: () => {},
    createBuffer: () => ({ id: 1 }),
    bindBuffer: () => {},
    bufferData: () => {},
    deleteBuffer: () => {
      state.deletedBuffers++;
    },
    getAttribLocation: () => 0,
    enableVertexAttribArray: () => {},
    vertexAttribPointer: () => {},
    getUniformLocation: (_prog: unknown, name: string) => ({ name }),
    uniform3fv: (loc: unknown, val: unknown) => {
      state.uniform3fvCalls.push([loc, val]);
    },
    uniform1f: (loc: unknown, val: number) => {
      state.uniform1fCalls.push([loc, val]);
    },
    uniform2f: () => {},
    uniform4f: (loc: unknown, x: number, y: number, z: number, w: number) => {
      state.uniform4fCalls.push([loc, x, y, z, w]);
    },
    viewport: (x: number, y: number, w: number, h: number) => {
      state.viewports.push([x, y, w, h]);
    },
    drawArrays: () => {
      state.draws++;
    },
    getExtension: (name: string) =>
      name === 'WEBGL_lose_context'
        ? {
            loseContext: () => {
              state.lostContextCalls++;
              state.lost = true;
            },
          }
        : null,
    ...overrides,
  };
  return { gl, state };
}

function makeFakeObserverClass(records: Array<{ disconnected: boolean; observed: unknown[]; fire: (arg: unknown) => void }>) {
  return class FakeObserver {
    cb: (arg: unknown) => void;
    entry: { disconnected: boolean; observed: unknown[]; fire: (arg: unknown) => void };
    constructor(cb: (arg: unknown) => void) {
      this.cb = cb;
      this.entry = {
        disconnected: false,
        observed: [],
        fire: (arg: unknown) => this.cb(arg),
      };
      records.push(this.entry);
    }
    observe(target: unknown) {
      this.entry.observed.push(target);
    }
    unobserve() {}
    disconnect() {
      this.entry.disconnected = true;
    }
  };
}

describe('portals/shared/js/cm_font.js hardening', () => {
  it('exports deeply frozen authentic CM_GLYPHS tables with valid metrics and paths', () => {
    const glyphTables = CM_GLYPHS as Record<string, Record<string, [number, string]>>;
    assert.deepEqual(Object.keys(glyphTables), ['r', 'i', 'sy', 'ex']);
    assert.equal(Object.isFrozen(glyphTables), true);
    for (const table of Object.values(glyphTables)) {
      assert.equal(Object.isFrozen(table), true);
      for (const entry of Object.values(table)) {
        assert.equal(Object.isFrozen(entry), true);
        assert.equal(Array.isArray(entry), true);
        assert.equal(entry.length, 2);
        assert.equal(typeof entry[0], 'number');
        assert.equal(Number.isFinite(entry[0]), true);
        assert.ok(entry[0] > 0);
        assert.equal(typeof entry[1], 'string');
        if (entry[1]) {
          assert.match(entry[1], /^[MLQZ0-9.\-\s]+$/);
        }
      }
    }
    assert.throws(() => {
      glyphTables.r.A[0] = 0;
    }, TypeError);
  });

  it('getCMGlyph handles valid lookups, Roman fallback, missing glyphs, and prototype keys', () => {
    assert.equal(getCMGlyph('r', 'A'), CM_GLYPHS.r.A);
    assert.equal(getCMGlyph('i', 'sigma'), CM_GLYPHS.i.sigma);
    assert.equal(getCMGlyph('sy', 'odot'), CM_GLYPHS.sy.odot);
    assert.equal(getCMGlyph('ex', 'langle'), CM_GLYPHS.ex.langle);
    // Falls back to Roman table when missing in requested font table
    assert.equal(getCMGlyph('sy', 'A'), CM_GLYPHS.r.A);
    assert.equal(getCMGlyph('unknown', 'B'), CM_GLYPHS.r.B);
    // Missing glyph and prototype/non-string keys safely fall back to space glyph
    const space = CM_GLYPHS.r[' '];
    assert.deepEqual(space, [333.3, '']);
    assert.equal(getCMGlyph('r', 'nonexistent'), space);
    assert.equal(getCMGlyph('r', '__proto__'), space);
    assert.equal(getCMGlyph('r', 'constructor'), space);
    assert.equal(getCMGlyph('constructor', 'toString'), space);
    assert.equal(getCMGlyph(null, undefined), space);
  });

  it('export3d layoutCMText and measureCMText remain healthy with frozen CM_GLYPHS', async () => {
    const export3d = await loadShared<{
      layoutCMText: (s: unknown) => { glyphs: unknown[]; widthEm: number };
      measureCMText: (s: unknown, pt: number) => number;
    }>('export3d.js');
    const res = export3d.layoutCMText('$\\Delta x$ [kpc] \\#');
    assert.ok(res.glyphs.length > 0);
    assert.ok(Number.isFinite(res.widthEm) && res.widthEm > 0);
    assert.ok(export3d.measureCMText('HI', 12) > 0);
    assert.equal(export3d.measureCMText('HI', NaN), 0);
  });
});

describe('portals/shared/js/features.js pure helpers hardening', () => {
  it('createHistory guards invalid opts, circular snapshots, and BigInt values', async () => {
    const { createHistory } = await loadShared<FeaturesModule>('features.js');
    const hNull = createHistory(null);
    hNull.reset({ a: 1 });
    assert.equal(hNull.push({ a: 1 }), false);
    assert.equal(hNull.push({ a: 2 }), true);
    assert.deepEqual(hNull.undo(), { a: 1 });
    assert.deepEqual(hNull.redo(), { a: 2 });

    const hBadLimit = createHistory({ limit: 0, eq: 'not-a-fn' });
    for (let i = 0; i < 65; i++) hBadLimit.push({ i });
    assert.equal(hBadLimit.size, 60);

    const hNanLimit = createHistory({ limit: NaN });
    for (let i = 0; i < 65; i++) hNanLimit.push({ i });
    assert.equal(hNanLimit.size, 60);

    const circ: Record<string, unknown> = { label: 'loop' };
    circ.self = circ;
    assert.equal(hNull.push(circ), true);
    assert.equal(hNull.push(circ), false);
    assert.equal(hNull.push(BigInt(42)), true);
    assert.equal(hNull.push(BigInt(42)), false);
    assert.equal(hNull.push(+0), true);
    assert.equal(hNull.push(-0), false);
  });

  it('keyAction guards missing events, non-string keys, and prototype property names', async () => {
    const { keyAction } = await loadShared<FeaturesModule>('features.js');
    assert.equal(keyAction(null), null);
    assert.equal(keyAction({ key: 1 }), null);
    assert.equal(keyAction({ key: 'u', isComposing: true }), null);
    assert.equal(keyAction({ key: 'u' }, 'text'), null);
    assert.equal(keyAction({ key: 'u' }, '3d'), null);
    assert.equal(keyAction({ key: '?' }, '3d'), 'help');
    assert.equal(keyAction({ key: 'u' }, 'page'), 'undo');
    assert.equal(keyAction({ key: 'U' }, 'page'), 'redo');
    assert.equal(keyAction({ key: 'z', ctrlKey: true }), 'undo');
    assert.equal(keyAction({ key: 'Z', metaKey: true, shiftKey: true }), 'redo');
    assert.equal(keyAction({ key: 'y', ctrlKey: true }), 'redo');
    assert.equal(keyAction({ key: 'toString' }), null);
    assert.equal(keyAction({ key: 'constructor' }), null);
    assert.equal(keyAction({ key: '__proto__' }), null);
    assert.equal(keyAction({ key: 'valueOf' }), null);
  });

  it('pickRandom handles duplicates, non-array lists, and out-of-range rng values', async () => {
    const { pickRandom } = await loadShared<FeaturesModule>('features.js');
    assert.equal(pickRandom(null, 'a'), null);
    assert.equal(pickRandom('abc', 'a'), null);
    assert.equal(pickRandom([null, { id: '' }], 'a'), null);
    assert.equal(pickRandom([{ id: 'a' }, { id: 'a' }], 'a', () => 0.5), 'a');
    assert.equal(pickRandom([{ id: 'a' }, { id: 'b' }], 'a', () => -10), 'b');
    assert.equal(pickRandom([{ id: 'a' }, { id: 'b' }], 'a', () => NaN), 'b');
    assert.equal(pickRandom([{ id: 'a' }, { id: 'b' }, { id: 'c' }], 'a', () => 99), 'c');
    assert.equal(pickRandom([{ id: 'a' }, { id: 'b' }], 'a', 'not-fn'), 'b');
  });

  it('csvCell, spectraCSV, and fitCSV clamp precision and survive malformed inputs', async () => {
    const { csvCell, spectraCSV, fitCSV } = await loadShared<FeaturesModule>('features.js');
    assert.equal(csvCell(1.23456, 2), '1.23');
    assert.equal(csvCell(1.5, -5), '2');
    assert.equal(csvCell(1.5, 999), `1.5${'0'.repeat(99)}`);
    assert.equal(csvCell(1.5, NaN), '1.5');
    assert.equal(csvCell(NaN, 2), '');
    assert.equal(csvCell(Infinity, 2), '');
    assert.equal(csvCell(null), '');
    assert.equal(csvCell('a,"b"\nc'), '"a,""b""\nc"');

    assert.equal(spectraCSV(), 'ion,case,R,snr,seed,v_kms,flux,sigma,model\n');
    const spOut = spectraCSV({
      meta: 'invalid-meta',
      panels: [
        null,
        { ion: 'HI', v: new Float32Array([-10, 0, 200]), flux: null, sigma: new Float32Array([0.1, 0.2]), model: undefined },
      ],
      v0: -50,
      v1: 50,
    });
    assert.equal(spOut.startsWith('ion,case,R,snr,seed,v_kms,flux,sigma,model\n'), true);
    assert.equal(spOut.trim().split('\n').length, 3);

    // String array-like fields must not be indexed character-by-character
    const spStr = spectraCSV({
      panels: [
        { ion: 'HI', v: '123', flux: '456', sigma: '789', model: '012' },
        { ion: 'HI', v: [0], flux: '456', sigma: '789', model: '012' },
      ],
    });
    assert.equal(spStr, 'ion,case,R,snr,seed,v_kms,flux,sigma,model\nHI,,,,,0.00,,,\n');

    assert.equal(fitCSV(null), 'ion,case,R,snr,v_kms,dv_kms,logN,dlogN,logN_lower,b_kms,db_kms,flags\n');
    const fitOut = fitCSV({
      meta: { note: 'line1\nline2' },
      panels: [
        null,
        { ion: 'OVI', comps: 'bad' },
        {
          ion: 'CIV',
          label: 'C IV',
          ci: 0,
          R: 20000,
          sn: 15,
          comps: [null, { v: 12.34, dv: 1.2, logN: 14.1, dlogN: 0.1, b: 22.5, db: 2.3, limit: true, lo: 14.5, tags: 'sat' }],
        },
      ],
    });
    assert.match(fitOut, /^# note: line1 line2\n/);
    assert.match(fitOut, /C IV,0,20000,15,12\.3,,,,14\.50,22\.5,,sat/);
  });
});

describe('portals/shared/js/features.js initFeatures lifecycle & DOM guards', () => {
  it('returns null when ctx or document is unavailable', async () => {
    const { initFeatures } = await loadShared<FeaturesModule>('features.js');
    assert.equal(initFeatures(null), null);
    assert.equal(initFeatures({}), null);
  });

  it('wires features, strips token, handles detached DOM, exports CSV, and cleans up on destroy', async () => {
    const { initFeatures } = await loadShared<FeaturesModule>('features.js');
    const dom = setupDom({ url: 'https://example.test/portal/?token=secret123&view=1#state' });
    const { document, window } = dom;
    try {
      document.body.innerHTML = `
        <div id="cl-learn"></div>
        <div id="cl-share"></div>
        <button id="next"></button>
        <div id="inst-wrap"><h4 id="h-inst">Instrument</h4></div>
        <select id="intr"></select>
        <div id="ion-chips"><button data-ion="HI">HI</button><button data-ion="OVI">OVI</button></div>
        <div id="dl-menu"></div>
        <div id="spectra"></div>
      `;

      const notes: Array<[string, string | undefined]> = [];
      const saved: Array<{ name: string; type: string; text: string }> = [];
      let selected: string | null = null;
      let tab: string | null = null;
      let ions = ['HI', 'OVI'];
      let snap = { r: 20000, sn: 15 };
      let loadedState = false;
      let fitState = false;
      let caseRsValue: [number, number] | undefined = undefined;
      const openCalls: number[] = [];
      let closeCalls = 0;

      Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true });
      let copied = '';
      Object.defineProperty(globalThis, 'navigator', {
        value: {
          clipboard: {
            writeText: async (txt: string) => {
              copied = txt;
            },
          },
        },
        configurable: true,
      });

      const handle = initFeatures({
        S: { id: 's1', get ions() { return ions; }, vc: 0, vhw: 100, get fit() { return fitState; } },
        ION: { HI: { label: 'H I' }, OVI: { label: 'O VI' } },
        note: (msg: string, cls?: string) => notes.push([msg, cls]),
        save: (blob: Blob, name: string) => {
          void blob.text().then((text) => saved.push({ name, type: blob.type, text }));
        },
        writeHash: () => {},
        openPop: (_btn: HTMLElement, pop: HTMLElement) => {
          pop.hidden = false;
          openCalls.push(1);
        },
        closePops: () => {
          closeCalls++;
          const pop = document.getElementById('keys-pop');
          if (pop) pop.hidden = true;
        },
        showTab: (t: string) => {
          tab = t;
        },
        select: (id: string) => {
          selected = id;
        },
        pool: () => [{ id: 's1' }, { id: 's2' }],
        loaded: () => loadedState,
        failed: () => false,
        panels: () => [{ ion: 'HI', ci: 0 }],
        data: () => ({ seed: 7, v: [-20, 20], flux: [0.9, 1.0], sigma: 0.05, model: [0.92, 0.99] }),
        fit: () => ({ comps: [{ v: 5, dv: 1, logN: 13.5, dlogN: 0.1, b: 18, db: 2 }] }),
        quality: () => ({ limit: false, tags: ['good'] }),
        caseRS: () => caseRsValue,
        entry: () => ({ orientation: 'edge', b_kpc: 30, azimuth_deg: 90, seed: 3 }),
        setIons: (next: string[]) => {
          ions = next;
        },
        getSnap: () => ({ ...snap }),
        applySnap: (s: { r: number; sn: number }) => {
          snap = { ...s };
        },
      });

      assert.ok(handle);
      assert.ok(document.getElementById('share'));
      assert.ok(document.getElementById('keys-open'));
      assert.ok(document.getElementById('keys-pop'));
      assert.ok(document.getElementById('rand'));
      assert.ok(document.getElementById('dlcsv'));
      assert.ok(document.getElementById('dlfit'));
      assert.ok(document.getElementById('dllink'));
      assert.ok(document.querySelector('#inst-wrap .hd'));

      // Copy link strips ?token=
      assert.equal(await handle.copyLink(), true);
      assert.equal(copied.includes('token='), false);
      assert.equal(copied.includes('view=1'), true);
      assert.equal(document.getElementById('share')?.classList.contains('done'), true);

      // Random avoids current id
      assert.equal(handle.random(), 's2');
      assert.equal(selected, 's2');

      // Shift-click solo chip
      const oviChip = document.querySelector('#ion-chips button[data-ion="OVI"]')!;
      oviChip.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true, shiftKey: true }) as unknown as Event);
      assert.deepEqual(ions, ['OVI']);

      // Export guards: unloaded, fit off, undefined caseRS
      assert.equal(handle.exportSpectra(), null);
      assert.equal(handle.exportFits(), null);
      loadedState = true;
      fitState = true;
      const spCsv = handle.exportSpectra();
      assert.ok(spCsv && spCsv.includes('H I'));
      assert.equal(spCsv.includes('secret123'), false);
      const ftCsv = handle.exportFits();
      assert.ok(ftCsv && ftCsv.includes('H I'));
      caseRsValue = [10000, 20];

      // Undo/redo flow and keyboard shortcuts
      snap = { r: 40000, sn: 30 };
      assert.equal(handle.undo(), true);
      assert.equal(snap.r, 20000);
      assert.equal(handle.redo(), true);
      assert.equal(snap.r, 40000);
      window.dispatchEvent(new window.KeyboardEvent('keydown', { key: '?', bubbles: true, cancelable: true }));
      assert.equal(openCalls.length, 1);
      window.dispatchEvent(new window.KeyboardEvent('keydown', { key: '2', bubbles: true, cancelable: true }));
      assert.equal(tab, '3d');
      assert.ok(closeCalls >= 2);

      // Loading feedback sets aria-busy while unloaded, clears on destroy
      loadedState = false;
      window.dispatchEvent(new window.Event('tng:select'));
      await waitMs(15);
      assert.equal(document.getElementById('spectra')?.getAttribute('aria-busy'), 'true');
      assert.equal(document.getElementById('spectra')?.dataset.busy, '1');

      // Destroy removes injected DOM, unwraps .hd, clears aria-busy/data-busy, cancels listeners and timers, and is idempotent
      handle.destroy();
      handle.destroy();
      assert.equal(document.getElementById('spectra')?.getAttribute('aria-busy'), null);
      assert.equal(document.getElementById('spectra')?.dataset.busy, undefined);
      assert.equal(document.getElementById('share'), null);
      assert.equal(document.getElementById('keys-open'), null);
      assert.equal(document.getElementById('keys-pop'), null);
      assert.equal(document.getElementById('rand'), null);
      assert.equal(document.getElementById('dlcsv'), null);
      assert.equal(document.querySelector('#inst-wrap .hd'), null);
      assert.equal(document.getElementById('h-inst')?.parentElement?.id, 'inst-wrap');

      tab = null;
      window.dispatchEvent(new window.KeyboardEvent('keydown', { key: '1', bubbles: true, cancelable: true }));
      assert.equal(tab, null);
      await flushMicrotasks();
      assert.ok(saved.length >= 2);
      assert.ok(notes.length >= 1);
    } finally {
      delete (globalThis as Record<string, unknown>).navigator;
      dom.teardown();
    }
  });

  it('redo preserves redo stack when getSnap diverges after undo and copyLink aborts side effects after destroy', async () => {
    const { initFeatures } = await loadShared<FeaturesModule>('features.js');
    const dom = setupDom({ url: 'https://example.test/portal/' });
    const { document, window } = dom;
    try {
      document.body.innerHTML = '<div id="inst-wrap"><h4 id="h-inst">Instrument</h4></div><div id="spectra"></div>';
      let snap = { r: 10000, sn: 10 };
      const notes: string[] = [];
      let resolveCopy!: () => void;
      Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true });
      Object.defineProperty(globalThis, 'navigator', {
        value: {
          clipboard: {
            writeText: () =>
              new Promise<void>((resolve) => {
                resolveCopy = resolve;
              }),
          },
        },
        configurable: true,
      });

      const handle = initFeatures({
        S: { id: 's1', ions: ['HI'] },
        note: (msg: string) => notes.push(msg),
        getSnap: () => ({ ...snap }),
        applySnap: (s: { r: number; sn: number }) => {
          // Simulate app.js normalizing state on applySnap (e.g., clamping)
          snap = { r: s.r, sn: s.sn + 1 };
        },
      });
      assert.ok(handle);

      snap = { r: 20000, sn: 20 };
      assert.equal(handle.undo(), true);
      assert.deepEqual(snap, { r: 10000, sn: 11 });
      // Even though getSnap() now diverges from list[0] (and even after a transient edit), redo() must not truncate the stack
      snap = { r: 15000, sn: 15 };
      assert.equal(handle.redo(), true);
      assert.deepEqual(snap, { r: 20000, sn: 21 });

      const copyPromise = handle.copyLink();
      handle.destroy();
      resolveCopy();
      assert.equal(await copyPromise, true);
      assert.equal(notes.includes('link to this view copied'), false);
    } finally {
      delete (globalThis as Record<string, unknown>).navigator;
      dom.teardown();
    }
  });
});

describe('portals/shared/js/liquidbg.js hardening', () => {
  it('hexRGB parses valid #rrggbb/#rgb and falls back cleanly on bad input', async () => {
    const { hexRGB, PALETTES } = await loadShared<LiquidBgModule>('liquidbg.js');
    assert.deepEqual(hexRGB('#000000'), [0, 0, 0]);
    assert.deepEqual(hexRGB('#fff'), [1, 1, 1]);
    assert.deepEqual(hexRGB('#ff0080'), [1, 0, 128 / 255]);
    assert.deepEqual(hexRGB('not-a-color'), [0, 0, 0]);
    assert.deepEqual(hexRGB(null), [0, 0, 0]);
    assert.deepEqual(hexRGB(undefined), [0, 0, 0]);
    assert.ok(PALETTES.dark && PALETTES.light);
  });

  it('bgOff and gpuLite guard missing browser APIs and respect query params/tiers', async () => {
    const { bgOff, gpuLite } = await loadShared<LiquidBgModule>('liquidbg.js');
    const dom = setupDom({ url: 'http://127.0.0.1:8790/?bg=off&gpu=lite' });
    try {
      assert.equal(bgOff(), true);
      assert.equal(gpuLite(), true);
    } finally {
      dom.teardown();
    }

    const dom2 = setupDom({ url: 'http://127.0.0.1:8790/?gpu=full' });
    try {
      assert.equal(bgOff(), false);
      assert.equal(gpuLite(), false);
    } finally {
      dom2.teardown();
    }

    // Empty/null sessionStorage value must not trip Date.now() - Number(raw) < 9e5 under low mocked clocks
    const dom3 = setupDom({ url: 'http://127.0.0.1:8790/' });
    const prevNow = Date.now;
    try {
      Date.now = () => 1000;
      dom3.window.sessionStorage.setItem('tng50.gpuLite', '');
      assert.equal(gpuLite(), false);
    } finally {
      Date.now = prevNow;
      dom3.teardown();
    }

    // Without matchMedia or navigator, gpuLite must not throw
    const prevMM = (globalThis as Record<string, unknown>).matchMedia;
    const prevNav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    delete (globalThis as Record<string, unknown>).matchMedia;
    Object.defineProperty(globalThis, 'navigator', { value: undefined, configurable: true });
    try {
      assert.equal(typeof gpuLite(), 'boolean');
    } finally {
      if (prevMM !== undefined) (globalThis as Record<string, unknown>).matchMedia = prevMM;
      if (prevNav) Object.defineProperty(globalThis, 'navigator', prevNav);
    }
  });

  it('returns null when ?bg=off or DOM is missing', async () => {
    const { initLiquidBg } = await loadShared<LiquidBgModule>('liquidbg.js');
    assert.equal(initLiquidBg(null), null);
    const dom = setupDom({ url: 'http://127.0.0.1:8790/?bg=off' });
    try {
      assert.equal(initLiquidBg({ name: 'off-test' }), null);
    } finally {
      dom.teardown();
    }
  });

  it('falls back cleanly on low tier, null WebGL, shader failure, null buffer, and bad attrib', async () => {
    const { initLiquidBg } = await loadShared<LiquidBgModule>('liquidbg.js');
    const cases: Array<{ name: string; tier?: string; getCtx: () => unknown }> = [
      { name: 'low-tier', tier: 'low', getCtx: () => null },
      { name: 'null-gl', tier: 'high', getCtx: () => null },
      {
        name: 'shader-fail',
        tier: 'high',
        getCtx: () => createFakeGl({ getShaderParameter: () => false, getShaderInfoLog: () => 'bad shader' }).gl,
      },
      {
        name: 'null-buf',
        tier: 'high',
        getCtx: () => createFakeGl({ createBuffer: () => null }).gl,
      },
      {
        name: 'bad-attrib',
        tier: 'high',
        getCtx: () => createFakeGl({ getAttribLocation: () => -1 }).gl,
      },
    ];

    for (const tc of cases) {
      const dom = setupDom({ url: 'http://127.0.0.1:8790/' });
      const prevWarn = console.warn;
      const prevIdle = (dom.window as unknown as Record<string, unknown>).requestIdleCallback;
      console.warn = () => {};
      try {
        dom.document.documentElement.dataset.tier = tc.tier!;
        Object.defineProperty(dom.document, 'readyState', { value: 'complete', configurable: true });
        (dom.window as unknown as Record<string, unknown>).requestIdleCallback = (fn: () => void) => {
          fn();
          return 1;
        };
        const host = dom.document.createElement('div');
        dom.document.body.appendChild(host);
        const origCreate = dom.document.createElement.bind(dom.document);
        dom.document.createElement = ((tag: string) => {
          const el = origCreate(tag);
          if (tag === 'canvas') {
            (el as unknown as { getContext: () => unknown }).getContext = tc.getCtx;
          }
          return el;
        }) as typeof dom.document.createElement;

        const handle = initLiquidBg({ host, name: tc.name });
        assert.ok(handle);
        await waitMs(25);
        assert.equal(handle.state().mode, 'fallback', tc.name);
        assert.equal(host.classList.contains('lmbg-fallback'), true, tc.name);
        handle.destroy();
      } finally {
        console.warn = prevWarn;
        if (prevIdle === undefined) delete (dom.window as unknown as Record<string, unknown>).requestIdleCallback;
        dom.teardown();
      }
    }
  });

  it('honors reduced-motion, calm/palette guards, context loss, observers, and clean destroy', async () => {
    const { initLiquidBg } = await loadShared<LiquidBgModule>('liquidbg.js');
    const dom = setupDom({ url: 'http://127.0.0.1:8790/', theme: 'dark' });
    const observers: Array<{ disconnected: boolean; observed: unknown[]; fire: (arg: unknown) => void }> = [];
    const prevRO = (globalThis as Record<string, unknown>).ResizeObserver;
    const prevIO = (globalThis as Record<string, unknown>).IntersectionObserver;
    let reduced = true;
    const mqListeners = new Map<string, Array<() => void>>();

    try {
      dom.document.documentElement.dataset.tier = 'high';
      Object.defineProperty(dom.document, 'readyState', { value: 'complete', configurable: true });
      (dom.window as unknown as Record<string, unknown>).requestIdleCallback = (fn: () => void) => {
        fn();
        return 1;
      };
      (globalThis as Record<string, unknown>).ResizeObserver = makeFakeObserverClass(observers);
      (globalThis as Record<string, unknown>).IntersectionObserver = makeFakeObserverClass(observers);
      (globalThis as Record<string, unknown>).matchMedia = (q: string) => ({
        matches: q.includes('prefers-reduced-motion') ? reduced : false,
        media: q,
        addListener: (fn: () => void) => {
          const list = mqListeners.get(q) ?? [];
          list.push(fn);
          mqListeners.set(q, list);
        },
        removeListener: (fn: () => void) => {
          const list = mqListeners.get(q) ?? [];
          mqListeners.set(q, list.filter((f) => f !== fn));
        },
      });

      const fake = createFakeGl();
      const host = dom.document.createElement('div');
      dom.document.body.appendChild(host);
      const calmEl = dom.document.createElement('div');
      calmEl.getClientRects = () => ({ length: 1 } as unknown as DOMRectList);
      calmEl.getBoundingClientRect = () => ({ left: 10, top: 20, right: 110, bottom: 220, width: 100, height: 200 } as DOMRect);
      const origCreate = dom.document.createElement.bind(dom.document);
      dom.document.createElement = ((tag: string) => {
        const el = origCreate(tag);
        if (tag === 'canvas') {
          el.getBoundingClientRect = () => ({ left: 0, top: 0, right: 400, bottom: 300, width: 400, height: 300 } as DOMRect);
          (el as unknown as { getContext: () => unknown }).getContext = () => fake.gl;
        }
        return el;
      }) as typeof dom.document.createElement;

      const handle = initLiquidBg({
        host,
        name: 'rm-test',
        calm: () => calmEl,
        observe: [null, calmEl, 42],
        palette: { low: [1, NaN, 0], amt: NaN, vig: 0.5 },
      });
      assert.ok(handle);
      await waitMs(25);

      const st = handle.state();
      assert.equal(st.mode, 'static');
      assert.equal(st.running, false);
      assert.equal(st.frames, 1);
      assert.equal(handle.canvas.style.transition, 'none');
      assert.ok(fake.state.uniform4fCalls.length > 0);
      // Bad palette fields fell back to defaults instead of NaN
      assert.ok(fake.state.uniform3fvCalls.every(([, v]) => Array.isArray(v) && v.every((n) => Number.isFinite(n))));
      assert.ok(fake.state.uniform1fCalls.every(([, v]) => Number.isFinite(v)));

      // Toggling reduced-motion off switches to anim and restores transition
      reduced = false;
      for (const fn of mqListeners.get('(prefers-reduced-motion: reduce)') ?? []) fn();
      assert.equal(handle.state().mode, 'anim');
      assert.equal(handle.state().running, true);
      assert.equal(handle.canvas.style.transition, 'opacity .9s ease');

      // Pause/resume stops and restarts cleanly
      handle.pause('test');
      assert.equal(handle.state().running, false);
      assert.ok(handle.state().paused.includes('test'));
      handle.resume('test');
      assert.equal(handle.state().running, true);

      // Context loss transitions to fallback, disconnects observers, and cleans up
      const lostEv = new dom.window.Event('webglcontextlost', { cancelable: true }) as unknown as Event;
      fake.state.lost = true;
      handle.canvas.dispatchEvent(lostEv);
      assert.equal(lostEv.defaultPrevented, true);
      assert.equal(handle.state().lost, true);
      assert.equal(handle.state().mode, 'fallback');
      assert.equal(host.classList.contains('lmbg-fallback'), true);
      assert.ok(observers.length >= 2);
      assert.ok(observers.every((o) => o.disconnected));

      // Destroy when context is already lost skips deleteBuffer/deleteProgram and removes registry entry
      handle.destroy();
      handle.destroy();
      assert.equal(fake.state.deletedBuffers, 0);
      assert.equal(fake.state.deletedPrograms, 0);
      assert.equal(fake.state.lostContextCalls, 1);
      const reg = (dom.window as unknown as { __liquidBg?: Record<string, unknown> }).__liquidBg;
      assert.equal(reg?.['rm-test'], undefined);

      // Live-context destroy releases GL buffers and programs
      const fakeLive = createFakeGl();
      const liveHost = dom.document.createElement('div');
      dom.document.body.appendChild(liveHost);
      dom.document.createElement = ((tag: string) => {
        const el = origCreate(tag);
        if (tag === 'canvas') {
          el.getBoundingClientRect = () => ({ left: 0, top: 0, right: 400, bottom: 300, width: 400, height: 300 } as DOMRect);
          (el as unknown as { getContext: () => unknown }).getContext = () => fakeLive.gl;
        }
        return el;
      }) as typeof dom.document.createElement;
      const liveHandle = initLiquidBg({ host: liveHost, name: 'live-destroy' });
      assert.ok(liveHandle);
      await waitMs(25);
      liveHandle.destroy();
      assert.equal(fakeLive.state.deletedBuffers, 1);
      assert.equal(fakeLive.state.deletedPrograms, 1);
      assert.equal(fakeLive.state.lostContextCalls, 1);
    } finally {
      if (prevRO === undefined) delete (globalThis as Record<string, unknown>).ResizeObserver;
      else (globalThis as Record<string, unknown>).ResizeObserver = prevRO;
      if (prevIO === undefined) delete (globalThis as Record<string, unknown>).IntersectionObserver;
      else (globalThis as Record<string, unknown>).IntersectionObserver = prevIO;
      dom.teardown();
    }
  });

  it('destroy before start cancels pending idle callback and never initializes WebGL', async () => {
    const { initLiquidBg } = await loadShared<LiquidBgModule>('liquidbg.js');
    const dom = setupDom({ url: 'http://127.0.0.1:8790/' });
    let cancelled = false;
    let ctxCalls = 0;
    try {
      dom.document.documentElement.dataset.tier = 'high';
      Object.defineProperty(dom.document, 'readyState', { value: 'complete', configurable: true });
      (dom.window as unknown as Record<string, unknown>).requestIdleCallback = () => 77;
      (dom.window as unknown as Record<string, unknown>).cancelIdleCallback = (id: number) => {
        if (id === 77) cancelled = true;
      };
      const origCreate = dom.document.createElement.bind(dom.document);
      dom.document.createElement = ((tag: string) => {
        const el = origCreate(tag);
        if (tag === 'canvas') {
          (el as unknown as { getContext: () => unknown }).getContext = () => {
            ctxCalls++;
            return null;
          };
        }
        return el;
      }) as typeof dom.document.createElement;

      const handle = initLiquidBg({ name: 'early-destroy' });
      assert.ok(handle);
      await waitMs(15);
      handle.destroy();
      assert.equal(cancelled, true);
      assert.equal(ctxCalls, 0);
      assert.equal(handle.state().mode, 'off');
    } finally {
      dom.teardown();
    }
  });
});
