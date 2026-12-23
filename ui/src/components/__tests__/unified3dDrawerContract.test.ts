// The 3D page (portals/unified3d/index.html): its markup is mounted, and the drawer functions run from its source.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { withDom } from '../../test/domHarness';
import { settingsStore } from '../../state/settings';
import { store } from '../../state/store';
import { Viewport3D } from '../Viewport3D';

const page = readFileSync(resolve(process.cwd(), '../portals/unified3d/index.html'), 'utf8');
const markup = page.slice(page.indexOf('<div id="unified3d-shell">'), page.indexOf('<script type="module">'));
const fn = (name: string): string => {
  const src = page.match(new RegExp(`\\nfunction ${name}\\([\\s\\S]*?\\n\\}\\n`))?.[0];
  assert.ok(src, name);
  return src;
};
const between = (a: string, b: string): string => {
  const i = page.indexOf(a);
  const j = page.indexOf(b, i);
  assert.ok(i > 0 && j > i, a);
  return page.slice(i, j);
};

describe('3D page: rail and drawer markup', () => {
  it('has five rail pills and five tabs in order, Field first', async () => {
    await withDom(({ document }) => {
      document.body.innerHTML = markup;
      const ids = (sel: string) => Array.from(document.querySelectorAll(sel)).map((e) => e.id);
      assert.deepEqual(ids('#v3d-left-rail button'), ['pill-controls', 'pill-recenter', 'pill-roi-mode', 'pill-two-point', 'pill-handsfree']);
      const tabs = Array.from(document.querySelectorAll('#v3d-drawer-tabs [role="tab"]'));
      assert.deepEqual(tabs.map((t) => t.textContent), ['Field', 'Render', 'Layers', 'Camera', 'Rays']);
      assert.deepEqual(tabs.map((t) => t.id), ['field', 'render', 'overlays', 'camera', 'rays'].map((k) => `v3d-tab-${k}`));
      assert.deepEqual(tabs.map((t) => (t as HTMLElement).dataset.drawerTabBtn), ['field', 'render', 'overlays', 'camera', 'rays']);
      assert.deepEqual(tabs.map((t) => t.getAttribute('aria-selected')), ['true', 'false', 'false', 'false', 'false']);
      assert.equal(document.getElementById('v3d-controls-drawer')?.dataset.activeTab, 'field');
      for (const id of ['v3d-quality-card', 'v3d-res-toggle', 'v3d-gpu-engine-card', 'v3d-gpu-status-pill']) {
        assert.equal(document.getElementById(id), null, id);
      }
      const adv = document.getElementById('v3d-advanced') as HTMLDetailsElement;
      assert.equal(adv.open, false);
      assert.ok(adv.querySelector('[data-v3d-render-mode="voronoi"]') && adv.querySelector('#v3d-webgpu-toggle'));
    });
  });

  it('has one tooltip attribute, no inline style, and no grid size, frame rate, pipe or ASCII power in its text', async () => {
    await withDom(({ document }) => {
      document.body.innerHTML = markup;
      assert.equal(document.querySelector('[data-tip],[data-tip-title],[title],[style]'), null);
      const controls = document.querySelectorAll('#v3d-left-rail button, #v3d-controls-drawer input, #v3d-controls-drawer select, .drawer-scroll-body button');
      for (const c of Array.from(controls)) assert.ok(c.getAttribute('data-tooltip'), c.outerHTML);
      const words = [document.body.textContent ?? '', ...Array.from(document.querySelectorAll('[data-tooltip],[aria-label]')).flatMap((e) => [e.getAttribute('data-tooltip') ?? '', e.getAttribute('aria-label') ?? ''])].join('\n');
      assert.doesNotMatch(words, /256|128|FPS|\||\^|\u00b7/);
    });
    assert.doesNotMatch(page.replace(/data-tip-placement/g, ''), /data-tip\b|dataset\.tip\b/);
    assert.doesNotMatch(page, /textContent = [^;\n]*(?:256|\bFPS\b| \| )/);
    assert.doesNotMatch(readFileSync(resolve(process.cwd(), '../portals/shared/js/picker.js'), 'utf8'), /"data-tip"|dataset\.tip\b/);
  });
});

describe('3D page: one control per setting', () => {
  for (const portal of ['cgm', 'icm', 'igm', 'ism']) {
    it(`${portal}: page and viewer cards share no id, no label and no choice`, async () => {
      const viewer = readFileSync(resolve(process.cwd(), `../portals/${portal}/js/viewer3d.js`), 'utf8');
      const a = viewer.indexOf('<div class="v3c-body">');
      const b = viewer.indexOf('<div class="v3c-lod"', a);
      assert.ok(a > 0 && b > a, 'control template not found');
      await withDom(({ document }) => {
        document.body.innerHTML = markup + viewer.slice(a, b);
        const all = (sel: string) => Array.from(document.querySelectorAll(sel));
        const twice = (xs: string[]) => xs.filter((x, i) => xs.indexOf(x) !== i);
        assert.deepEqual(twice(all('[id]').map((e) => e.id)), []);
        const labels = all('label[for], .lab, label:has(> input[type="checkbox"]), label:has(> input[type="radio"])')
          .map((e) => e.textContent!.trim()).filter((t) => t && !t.includes('${'));
        assert.ok(labels.length > 30, `found ${labels.length} labels`);
        assert.deepEqual(twice(labels), []);
        for (const attr of ['data-v3d-cmp-mode', 'data-v3d-render-mode', 'data-v3d-gpu-mode', 'data-v3d-proj', 'data-p']) {
          const values = all(`[${attr}]`).map((e) => e.getAttribute(attr)!);
          assert.ok(values.length > 0, attr);
          assert.deepEqual(twice(values), [], attr);
        }
        assert.equal(document.querySelector('[data-v3d-local-res]'), null, 'the grid is chosen in Settings');
      });
    });
  }
});

describe('3D page: drawer functions run from source', () => {
  it('keeps the shortcuts live after a click on a chip: b toggles the ROI probe, Space flips the blink pair', async () => {
    const handler = `${between('window.addEventListener("keydown", (e) => {\n  if (e.isComposing) return;', '\n}, true);\n')}\n}, true);`;
    await withDom(({ document, window }) => {
      document.body.innerHTML = markup;
      const seen: string[] = [];
      const rec = (name: string) => () => { seen.push(name); };
      const run = new Function('window', 'document', 'mode', 'setRoiMode', 'render3dCompareOverlay', 'forwardKeyToParent', `
        let cmp3dMode = mode, cmp3dBlinkSide = "A", roiDragState = null, roiMode = false, drawerOpen = true, viewer = null;
        const cmpSwipeHandle = null, sfx = () => {}, setDrawerOpen = () => {}, triggerHandsFree = () => {}; ${handler}`);
      run(window, document, 'blink', rec('roi'), rec('flip'), rec('forward'));
      const press = (sel: string, key: string, code: string) => {
        seen.length = 0;
        document.querySelector(sel)!.dispatchEvent(new window.KeyboardEvent('keydown', { key, code, bubbles: true, cancelable: true }) as unknown as Event);
        return seen.join();
      };
      assert.equal(press('[data-v3d-cmp-mode="blink"]', 'b', 'KeyB'), 'roi');
      assert.equal(press('[data-v3d-cmp-mode="blink"]', ' ', 'Space'), 'flip');
      assert.equal(press('#v3d-webgpu-toggle', ' ', 'Space'), '', 'Space still ticks a checkbox');
      assert.equal(press('[data-v3d-cmp-mode="blink"]', 'ArrowRight', 'ArrowRight'), '', 'arrows still move in the group');
      assert.equal(press('#v3d-cmp-split', 'b', 'KeyB'), '', 'other inputs keep their keys');
    });
  });

  it('reports a drawer change to the app even while the 3D view holds back its frames', async () => {
    let ran = 0;
    const schedule = new Function('applyView3dRules', 'requestAnimationFrame', `let view3dRulesTimer = 0; ${fn('scheduleView3dRules')} return scheduleView3dRules;`)(
      () => { ran += 1; },
      () => 1,
    );
    schedule();
    schedule();
    await new Promise((done) => setTimeout(done, 20));
    assert.equal(ran, 1);
  });

  it('draws the marker labels in a font a canvas can read', () => {
    const src = fn('renderPartTypeOverlay2D');
    assert.match(src, /ctx\.font = /);
    assert.doesNotMatch(src, /var\(--/, 'a canvas font ignores CSS variables and falls back to 10px sans-serif');
  });

  it('moves between the tabs by click and by arrow, Home and End keys, one tab stop at a time', async () => {
    await withDom(({ document, window }) => {
      document.body.innerHTML = markup;
      document.getElementById('v3d-controls-drawer')!.removeAttribute('inert'); // as when open
      const src = between('const DRAWER_TABS =', 'pillControlsBtn?.addEventListener');
      new Function('drawer', 'drawerTabBtns', 'drawerScrollEl', 'drawerTabsEl', 'sfx', 'viewer', 'requestAnimationFrame', src)(
        document.getElementById('v3d-controls-drawer'), Array.from(document.querySelectorAll('[data-drawer-tab-btn]')),
        document.getElementById('v3d-controls-scroll'), document.getElementById('v3d-drawer-tabs'), () => {}, null, () => 0);
      const active = () => document.getElementById('v3d-controls-drawer')?.dataset.activeTab;
      const key = (k: string) => document.getElementById('v3d-drawer-tabs')!.dispatchEvent(new window.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }) as unknown as Event);
      for (const [k, tab] of [['ArrowLeft', 'rays'], ['ArrowRight', 'field'], ['End', 'rays'], ['Home', 'field'], ['ArrowRight', 'render']]) {
        key(k);
        assert.equal(active(), tab, k);
        assert.equal(document.activeElement?.id, `v3d-tab-${tab}`);
        assert.equal(document.querySelectorAll('[role="tab"][tabindex="0"]').length, 1);
        assert.equal(document.getElementById('v3d-controls-scroll')?.getAttribute('aria-labelledby'), `v3d-tab-${tab}`);
      }
      document.getElementById('v3d-tab-overlays')!.click();
      assert.equal(active(), 'overlays');
    });
  });

  it('reloads a local snapshot as local data even when the address lost mode=, and keeps a render mode in it', () => {
    const reload = (search: string, n: number): URLSearchParams | null => {
      let to = '';
      const location = { href: `http://127.0.0.1:8800/portals/unified3d/index.html${search}`, replace: (u: string) => { to = u; } };
      new Function('location', 'n', `const mode = "local", activeLocalGridN = 256, drawerOpen = true, viewer = null,
        app = { customRay: { impactB: 0.3, azimuthDeg: 10, inclinationDeg: 60 } }, document = { documentElement: { dataset: {} } };
        const postToParent = () => {}, disposeStage = () => {};
        ${fn('switchLocalResolution')} switchLocalResolution(n);`)(location, n);
      return to ? new URL(to).searchParams : null;
    };
    const p = reload('?n=256&species=nH', 128)!;
    assert.deepEqual([p.get('mode'), p.get('n')], ['local', '128']);
    assert.deepEqual(reload('?mode=local&mode=emission&n=256', 128)!.getAll('mode'), ['local', 'emission']);
    assert.equal(reload('?n=256', 256), null, 'same grid, no reload');
  });

  it('stays local through 256, 128 and 256 while the viewer rewrites the address in between', () => {
    const viewer = readFileSync(resolve(process.cwd(), '../portals/cgm/js/viewer3d.js'), 'utf8');
    const isRenderMode = viewer.match(/const isRenderMode = .*;/)?.[0];
    const tfUrl = viewer.match(/function tfUrl\(\) \{[\s\S]*?\/\* sandboxed \*\/ \} \}/)?.[0];
    const readMode = page.match(/^const mode = qs\.get\("mode"\).*;$/m)?.[0];
    assert.ok(isRenderMode && tfUrl && readMode);
    const path = '/portals/unified3d/index.html';
    const location = {
      search: '?mode=local&n=256', pathname: path, hash: '',
      get href() { return `http://127.0.0.1:8800${path}${this.search}`; },
      replace(u: string) { this.search = new URL(u).search; },
    };
    const history = { state: null, replaceState: (_s: unknown, _t: string, u: string) => { location.search = new URL(u, location.href).search; } };
    // One page life: read the address, let the viewer rewrite it, then ask for the other grid.
    const life = new Function('location', 'history', 'renderMode', 'n', `const qs = new URLSearchParams(location.search); ${readMode}
      const activeLocalGridN = Number(qs.get("n")), drawerOpen = true, viewer = null;
      const app = { customRay: { impactB: 0.3, azimuthDeg: 10, inclinationDeg: 60 } }, document = { documentElement: { dataset: {} } };
      const postToParent = () => {}, disposeStage = () => {};
      { const mode = renderMode, species = "nH", emisLine = "a", CLOUDY_DEFAULT_LINE = "a", tfOk = () => true, isVel = () => false,
          encodeTF = () => "x", tfState = () => 0, tfCtx = () => 0; ${isRenderMode} ${tfUrl} tfUrl(); }
      ${fn('switchLocalResolution')} switchLocalResolution(n); return [mode, activeLocalGridN];`);
    assert.deepEqual(life(location, history, 'emission', 128), ['local', 256]);
    assert.deepEqual(life(location, history, 'emission', 256), ['local', 128]);
    assert.deepEqual(life(location, history, 'integral', 256), ['local', 256]);
    assert.equal(new URLSearchParams(location.search).get('mode'), 'local', 'a plain browser reload stays local too');
  });

  it('names the star source on the Stars checkbox and never guesses the grid', async () => {
    await withDom(({ document }) => {
      const run = (mode: string, galaxy: Record<string, unknown>) => {
        document.body.innerHTML = '<input id="v3-stars" data-tooltip="template">';
        const meta = new Function('mode', 'manifest', `let activeLocalGridN = null; ${fn('formatStarCountCompact')} ${fn('readVolumeMeta')}
          return readVolumeMeta(manifest);`)(mode, { galaxy });
        return [document.getElementById('v3-stars')!.dataset.tooltip, meta.gridN];
      };
      assert.deepEqual(run('local', { grid_n: 128, has_real_stars: true, num_stars: 6000 }), ['Starlight of 6k star particles in this cutout', 128]);
      assert.deepEqual(run('local', {}), ['Starlight estimated from the gas: this cutout has no star particles', null]);
      assert.deepEqual(run('hosted', {}), ['template', null]);
    });
  });

  it('takes valid accent colors and fonts from the app and drops the rest', async () => {
    await withDom(({ document }) => {
      const CSS = { supports: (_p: string, v: string) => !v.includes('bad') };
      const apply = new Function('CSS', `${fn('applyHostStyle')} return applyHostStyle;`)(CSS);
      const css = document.documentElement.style;
      apply({ accent: { base: '#fb7185', text: 'bad' }, font: 'Inter, sans-serif' });
      assert.equal(css.getPropertyValue('--cgs-accent'), '#fb7185');
      assert.equal(css.getPropertyValue('--cgs-accent-ink'), '');
      assert.equal(css.getPropertyValue('--sans'), 'Inter, sans-serif');
      apply({});
      assert.equal(css.getPropertyValue('--cgs-accent'), '');
    });
  });
});

describe('Viewport3D to the 3D page', () => {
  it('sends the accent with the theme and the grid of a new quality tier', async () => {
    await withDom(({ document }) => {
      settingsStore.reset();
      const vp = new Viewport3D();
      document.body.appendChild(vp.el);
      const sent: Array<Record<string, unknown>> = [];
      (vp as unknown as { post(p: Record<string, unknown>): void }).post = (p) => void sent.push(p);
      (vp as unknown as { iframeReady: boolean }).iframeReady = true;
      try {
        settingsStore.update({ accentTheme: 'crimson' });
        const theme = sent.find((m) => m.type === 'cgs-set-theme') as { accent?: { base?: string } } | undefined;
        assert.equal(theme?.accent?.base, document.documentElement.style.getPropertyValue('--accent'));
        assert.ok(theme?.accent?.base);
        settingsStore.update({ accentTheme: 'sapphire', theme: 'dark' });
        for (const flip of [() => store.patch({ theme: 'light' }), () => settingsStore.update({ theme: 'dark' }), () => settingsStore.update({ theme: 'light' })]) {
          flip();
          const last = sent.filter((m) => m.type === 'cgs-set-theme').at(-1) as { theme: string; accent: { base: string } };
          assert.equal(last.accent.base, last.theme === 'light' ? '#1d4ed8' : '#60a5fa', `accent of the ${last.theme} theme`);
        }
        settingsStore.update({ gpuTier: 'low' });
        settingsStore.update({ gpuTier: 'high' });
        assert.deepEqual(sent.filter((m) => m.type === 'cgs:set-local-resolution').map((m) => m.n), [128, 256]);
      } finally {
        vp.dispose();
        settingsStore.reset();
      }
    });
  });

  const mount = () => {
    const vp = new Viewport3D();
    document.body.appendChild(vp.el);
    const sent: Array<Record<string, any>> = [];
    const inner = vp as unknown as {
      post(p: Record<string, unknown>): void;
      iframeReady: boolean;
      localVizN: number | null;
      applyView3dRules(m: unknown): void;
      syncLiveStateAfterReady(): void;
      buildParams(s: unknown): Record<string, unknown>;
    };
    inner.post = (p) => void sent.push(p);
    inner.iframeReady = true;
    const of = (type: string) => sent.filter((m) => m.type === type);
    return { vp, inner, sent, of };
  };

  it('a Studio control never sends a setting the 3D drawer owns, also when replayed to a reloaded frame', async () => {
    await withDom(async () => {
      const { vp, inner, sent, of } = mount();
      try {
        const panel = (await vp.ensureRenderStudioPanel(true))!;
        const set = (id: string, v: string) => {
          const el = panel.el.querySelector<HTMLInputElement>(`[data-rs-control="${id}"]`)!;
          el.value = v;
          el.dispatchEvent(new Event('input'));
        };
        // The user moved the drawer: another map, less opacity.
        inner.applyView3dRules({ rules: {}, view: { cmap: 'magma', opacity: 0.3, starsOn: true, dustOn: true, dustLaw: 'pei' } });
        sent.length = 0;
        set('vol-gamma', '1.4');
        set('stars-size', '2');
        set('dust-strength', '1.5');
        set('stars-crisp', '1.5');
        const volume = of('cgs:renderStudio')[0].state.volume;
        assert.equal(volume.gamma, 1.4);
        assert.equal(volume.colormap, 'magma', 'the gamma curve is drawn on the map the drawer shows');
        const owned = ['opacity', 'densityFloor', 'densityCeiling'];
        for (const k of owned) assert.ok(!(k in volume), `${k} belongs to the drawer`);
        assert.equal(of('cgs:renderStudio').length, 1, 'star edits must not send a whole star section');
        assert.deepEqual(of('cgs:set-star-render'), [
          { type: 'cgs:set-star-render', pointSize: 2 },
          { type: 'cgs:set-star-render', dustStrength: 1.5 },
          { type: 'cgs:set-star-render', crispness: 1.5, Q: 12 },
        ]);

        inner.applyView3dRules({ rules: {}, view: { cmap: 'viridis', opacity: 0.6 } });
        sent.length = 0;
        inner.syncLiveStateAfterReady();
        const replay = of('cgs:renderStudio')[0].state;
        assert.deepEqual([replay.volume.gamma, replay.volume.colormap, replay.stars], [1.4, 'viridis', undefined]);
        for (const k of owned) assert.ok(!(k in replay.volume), `${k} must not be replayed`);
        assert.ok(of('cgs:set-star-render').some((m) => m.pointSize === 2 && m.dustStrength === 1.5));
      } finally {
        vp.dispose();
      }
    });
  });

  it('a preset sets the whole look, and a look starred without one leaves the drawer settings alone', async () => {
    await withDom(async () => {
      const { vp, sent, of } = mount();
      try {
        const panel = (await vp.ensureRenderStudioPanel(true))!;
        const plain = panel.starCurrentPreset('plain')!;
        assert.equal(plain.studioOnly, true);
        panel.applyProPreset('deep-cgm-halo');
        const look = of('cgs:renderStudio').at(-1)!.state;
        assert.deepEqual([look.volume.opacity, look.volume.densityFloor, look.stars.gasStarsBlend], [0.88, -5.4, 0.32]);
        // Same look again after the user moved the drawer: it must be sent again.
        sent.length = 0;
        panel.applyProPreset('deep-cgm-halo');
        assert.equal(of('cgs:renderStudio').at(-1)?.state.stars.gasStarsBlend, 0.32);
        assert.equal(panel.starCurrentPreset('full')!.studioOnly, undefined);
        sent.length = 0;
        panel.restoreStarredPreset(plain.id);
        for (const m of of('cgs:renderStudio')) {
          assert.equal(m.state.stars, undefined);
          assert.ok(!('densityFloor' in (m.state.volume ?? {})));
        }
        panel.restoreStarredPreset(panel.getStarredPresets().find((r) => r.name === 'full')!.id);
        assert.equal(of('cgs:renderStudio').at(-1)?.state.stars.gasStarsBlend, 0.32);
      } finally {
        vp.dispose();
      }
    });
  });

  it('keeps local data through 256, 128 and 256, also when the tier changes while the frame loads', async () => {
    await withDom(() => {
      settingsStore.reset();
      const { vp, inner, sent, of } = mount();
      const local = { ...store.get(), activeObject: { ...store.get().activeObject, hdf5Path: '/data/snap.hdf5' } };
      const grid = () => { const p = inner.buildParams(local); return [p.mode, p.n]; };
      try {
        assert.deepEqual(grid(), ['local', 256]);
        settingsStore.update({ gpuTier: 'low' });
        assert.deepEqual(grid(), ['local', 128]);
        inner.iframeReady = false;
        sent.length = 0;
        settingsStore.update({ gpuTier: 'high' });
        assert.equal(of('cgs:set-local-resolution').length, 0, 'the loading frame cannot listen yet');
        inner.iframeReady = true;
        inner.syncLiveStateAfterReady();
        assert.deepEqual(of('cgs:set-local-resolution').map((m) => m.n), [256]);
        assert.deepEqual(grid(), ['local', 256]);
      } finally {
        vp.dispose();
        settingsStore.reset();
      }
    });
  });
});
