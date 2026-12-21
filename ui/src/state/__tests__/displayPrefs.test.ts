import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { setupDom } from '../../test/domHarness';
import { CATALOG_OBJECTS } from '../../data/catalog';
import { Viewport3D } from '../../components/Viewport3D';
import { store } from '../store';
import {
  DISPLAY_PREFS_KEY,
  bindDisplayPrefs,
  readDisplayPrefs,
  resetDisplayPrefs,
  sanitizeDisplayPrefs,
  writeDisplayPrefs,
} from '../displayPrefs';

function withDom<T>(fn: () => T): T {
  const dom = setupDom();
  try {
    return fn();
  } finally {
    dom.teardown();
  }
}

describe('displayPrefs storage', () => {
  it('returns defaults (empty) when nothing is saved, corrupt, or from a newer version', () =>
    withDom(() => {
      assert.deepEqual(readDisplayPrefs(), {});
      localStorage.setItem(DISPLAY_PREFS_KEY, '{not json');
      assert.deepEqual(readDisplayPrefs(), {});
      localStorage.setItem(DISPLAY_PREFS_KEY, JSON.stringify({ v: 99, host: { layers: { starMix: 0.2 } } }));
      assert.deepEqual(readDisplayPrefs(), {});
      localStorage.setItem(DISPLAY_PREFS_KEY, '"a string"');
      assert.deepEqual(readDisplayPrefs(), {});
    }));

  it('migrates an unversioned file and drops unknown or invalid values', () =>
    withDom(() => {
      localStorage.setItem(
        DISPLAY_PREFS_KEY,
        JSON.stringify({ layers: { starMix: 5, gas: 'yes', dustLaw: 'bogus', dust: false, junk: 1 }, transfer: { colormap: 'viridis', gamma: -3 } }),
      );
      const p = readDisplayPrefs();
      assert.deepEqual(p.layers, { dust: false, starMix: 1 });
      assert.deepEqual(p.transfer, { gamma: 0.4, colormap: 'viridis' });
    }));

  it('never throws when storage is blocked and reports the failed write', () => {
    const dom = setupDom();
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      get() {
        throw new Error('blocked');
      },
    });
    try {
      assert.deepEqual(readDisplayPrefs(), {});
      assert.equal(writeDisplayPrefs({ renderMode3d: 'voronoi' }), false);
      assert.doesNotThrow(() => resetDisplayPrefs());
    } finally {
      dom.teardown();
    }
  });

  it('keeps the iframe frame section when the host section is written', () =>
    withDom(() => {
      localStorage.setItem(DISPLAY_PREFS_KEY, JSON.stringify({ v: 1, frame: { cmap: 'ice' } }));
      writeDisplayPrefs({ layers: { starMix: 0.3 } });
      const raw = JSON.parse(localStorage.getItem(DISPLAY_PREFS_KEY)!);
      assert.equal(raw.frame.cmap, 'ice');
      assert.equal(raw.host.layers.starMix, 0.3);
    }));

  it('sanitize rejects non-objects', () => {
    assert.deepEqual(sanitizeDisplayPrefs(null), {});
    assert.deepEqual(sanitizeDisplayPrefs(7), {});
    assert.deepEqual(sanitizeDisplayPrefs([]), {});
    assert.deepEqual(sanitizeDisplayPrefs({ v: 1, host: null, layers: { gas: false } }), {});
    assert.deepEqual(sanitizeDisplayPrefs({ v: 1, host: [], layers: { gas: false } }), {});
    assert.deepEqual(sanitizeDisplayPrefs({ v: 1, host: 'bad', layers: { gas: false } }), {});
    assert.deepEqual(sanitizeDisplayPrefs({ v: 1, host: { layers: [], transfer: [] } }), {});
  });

  it('guards against prototype pollution and inherited properties', () =>
    withDom(() => {
      const inherited = Object.create({
        v: 1,
        host: { layers: { gas: false }, transfer: { colormap: 'viridis' }, renderMode3d: 'voronoi' },
      });
      assert.deepEqual(sanitizeDisplayPrefs(inherited), {});

      const nullProto = Object.create(null) as Record<string, unknown>;
      nullProto.v = 1;
      const nullHost = Object.create(null) as Record<string, unknown>;
      nullHost.renderMode3d = 'slice';
      nullProto.host = nullHost;
      assert.deepEqual(sanitizeDisplayPrefs(nullProto), { renderMode3d: 'slice' });

      const protoJson = JSON.parse('{"v":1,"__proto__":{"polluted":true},"constructor":{"prototype":{"x":1}},"host":{"__proto__":{"gas":false},"layers":{"starMix":0.4,"__proto__":{"stars":false}}}}');
      assert.deepEqual(sanitizeDisplayPrefs(protoJson), { layers: { starMix: 0.4 } });
      assert.equal(({} as Record<string, unknown>).polluted, undefined);

      // writeDisplayPrefs sanitizes patch values and strips forbidden keys from prev (including inside frame)
      localStorage.setItem(
        DISPLAY_PREFS_KEY,
        '{"v":1,"__proto__":{"top":1},"constructor":{"bad":1},"frame":{"cmap":"ice","__proto__":{"nested":1}}}',
      );
      const ok = writeDisplayPrefs(
        JSON.parse('{"__proto__":{"p":1},"layers":{"starMix":99,"dustLaw":"bogus"},"transfer":{"gamma":-1,"colormap":"invalid"}}'),
      );
      assert.equal(ok, true);
      const savedText = localStorage.getItem(DISPLAY_PREFS_KEY)!;
      assert.equal(savedText.includes('__proto__'), false);
      assert.equal(savedText.includes('"constructor"'), false);
      const saved = JSON.parse(savedText);
      assert.deepEqual(saved.frame, { cmap: 'ice' });
      assert.deepEqual(saved.host, { layers: { starMix: 1 }, transfer: { gamma: 0.4 } });
      assert.equal(writeDisplayPrefs(null as unknown as Record<string, never>), false);
      assert.equal(writeDisplayPrefs([] as unknown as Record<string, never>), false);
    }));

  it('handles missing localStorage and non-string/empty storage reads safely', () => {
    const desc = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    try {
      Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        value: undefined,
      });
      assert.deepEqual(readDisplayPrefs(), {});
      assert.equal(writeDisplayPrefs({ renderMode3d: 'slice' }), false);
      assert.doesNotThrow(() => resetDisplayPrefs());

      Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        value: {
          getItem: () => '',
          setItem: () => {
            throw new Error('quota');
          },
          removeItem: () => {
            throw new Error('denied');
          },
        },
      });
      assert.deepEqual(readDisplayPrefs(), {});
      assert.equal(writeDisplayPrefs({ renderMode3d: 'slice' }), false);
      assert.doesNotThrow(() => resetDisplayPrefs());

      Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        value: {
          getItem: () => 123 as unknown as string,
          setItem: () => {},
          removeItem: () => {},
        },
      });
      assert.deepEqual(readDisplayPrefs(), {});
    } finally {
      if (desc) Object.defineProperty(globalThis, 'localStorage', desc);
      else delete (globalThis as Record<string, unknown>).localStorage;
    }
  });
});

describe('displayPrefs bound to the real store', () => {
  it('survives an object switch and a scale switch, comes back after a reload, and Reset restores defaults', () =>
    withDom(() => {
      const defaults = {
        layers: { ...store.get().layers },
        transfer: { ...store.get().transfer },
      };
      const binding = bindDisplayPrefs(store);
      try {
        store.updateLayers({ starMix: 0.33, gas: false, dust: false });
        store.updateTransfer({ colormap: 'viridis', densityGain: 2.5 });

        const here = store.get().activeObject;
        const other = CATALOG_OBJECTS.find((o) => o.id !== here.id && o.scale === here.scale)!;
        const otherScale = CATALOG_OBJECTS.find((o) => o.scale !== here.scale)!;
        for (const target of [other, otherScale, here]) {
          store.selectObject(target);
          const st = store.get();
          assert.equal(st.layers.starMix, 0.33);
          assert.equal(st.layers.gas, false);
          assert.equal(st.layers.dust, false);
          assert.equal(st.transfer.colormap, 'viridis');
          assert.equal(st.transfer.densityGain, 2.5);
        }

        // Reload: a fresh bind (new page) reads the saved values back into the store.
        binding.dispose();
        store.updateLayers(defaults.layers);
        store.updateTransfer(defaults.transfer);
        // dispose stopped saving, so the saved file still holds the user's values.
        const again = bindDisplayPrefs(store);
        assert.equal(store.get().layers.starMix, 0.33);
        assert.equal(store.get().transfer.colormap, 'viridis');

        again.reset();
        assert.equal(localStorage.getItem(DISPLAY_PREFS_KEY), null, 'Reset clears the saved file');
        assert.equal(store.get().layers.starMix, defaults.layers.starMix);
        assert.equal(store.get().layers.gas, defaults.layers.gas);
        assert.equal(store.get().transfer.colormap, defaults.transfer.colormap);
        again.dispose();
      } finally {
        binding.dispose();
        store.updateLayers(defaults.layers);
        store.updateTransfer(defaults.transfer);
      }
    }));

  it('a never-set value stays at its default after other settings are saved', () =>
    withDom(() => {
      const before = store.get().layers.starMu0;
      const binding = bindDisplayPrefs(store);
      try {
        store.updateLayers({ gas: false });
        assert.equal(store.get().layers.starMu0, before);
        assert.equal(readDisplayPrefs().layers?.starMu0, before); // saved as the default it already was
      } finally {
        binding.dispose();
        store.updateLayers({ gas: true });
      }
    }));
});

describe('3D render mode survives an object switch', () => {
  it('scheduleReload keeps the saved mode instead of resetting it to clipmap, Reset drops it', () =>
    withDom(() => {
      const vp = new Viewport3D({ deferInitialMount: true });
      try {
        vp.setRenderMode('voronoi'); // iframe not ready yet: stored as the wish
        assert.equal(readDisplayPrefs().renderMode3d, 'voronoi');
        (vp as unknown as { scheduleReload(): void }).scheduleReload();
        assert.equal(vp.getRenderMode(), 'voronoi');
        resetDisplayPrefs();
        vp.resetDisplay();
        assert.equal(vp.getRenderMode(), 'clipmap');
      } finally {
        (vp as unknown as { destroy?: () => void }).destroy?.();
      }
    }));

  it('a viewer created after a reload starts in the saved mode, not only after an object switch', () =>
    withDom(() => {
      writeDisplayPrefs({ renderMode3d: 'voronoi' });
      const vp = new Viewport3D({ deferInitialMount: true });
      try {
        assert.equal(vp.getRenderMode(), 'voronoi');
      } finally {
        (vp as unknown as { destroy?: () => void }).destroy?.();
        resetDisplayPrefs();
      }
    }));

  it('an automatic (silent) clipmap fallback from the viewer is not saved, a menu pick is', () =>
    withDom(() => {
      const vp = new Viewport3D({ deferInitialMount: true });
      const v = vp as unknown as { handleMessage(e: unknown): void; isTrustedIframeMessage(e: unknown): boolean; iframeReady: boolean; voronoiCapable: boolean };
      try {
        v.isTrustedIframeMessage = () => true;
        v.iframeReady = true;
        v.voronoiCapable = true;
        vp.setRenderMode('voronoi');
        v.handleMessage({ data: { type: 'cgs-render-mode-state', mode: 'clipmap', silent: true } });
        assert.equal(readDisplayPrefs().renderMode3d, 'voronoi', 'field-driven fallback must not overwrite the choice');
        v.handleMessage({ data: { type: 'cgs-render-mode-state', mode: 'slice', silent: false } });
        assert.equal(readDisplayPrefs().renderMode3d, 'slice');
      } finally {
        (vp as unknown as { destroy?: () => void }).destroy?.();
        resetDisplayPrefs();
      }
    }));
});
