import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { FigureComposerModal, roundScaleBar, type FigureComposerContext } from '../components/FigureComposerModal';
import { type CapturedView, readCapturedView } from '../lib/capturedView';
import { ION_CUBE_NOTE, noteLines } from '../lib/ionCubeModel';
import { withDom } from '../test/domHarness';
// @ts-expect-error -- plain JS shared portal module import
import { createStudioHostBridge, frameView } from '../../../portals/shared/js/studioHostBridge.js';

const PNG = 'data:image/png;base64,iVBORw0KGgo=';
const EMPTY = {
  stage: 'No 3D view captured yet. Open 3D View and try again.',
  spectra: 'No spectrum made yet. Open Spectra and try again.',
  analysis: 'No analysis plot made yet. Open Analysis and try again.',
};
const VIEW: CapturedView = {
  heightKpc: 400,
  flat: false,
  field: 'log₁₀ N(H I) [cm⁻²]',
  bar: { lo: 13.5, hi: 21.5, isLog: true, signed: false, stops: [[0, 'rgb(1,2,3)'], [1, 'rgb(250,240,230)']] },
};

type Op = [string, ...unknown[]];
interface Shot {
  ops: Op[];
  texts: string[];
  svg: string;
  tex: string;
  caption: string;
  live: string;
}

/** Open the composer on `over`, wait for the capture, and return what the preview drew and what the SVG and LaTeX hold. */
async function compose(
  over: Partial<FigureComposerContext>,
  frame: { w: number; h: number; pixel: [number, number, number, number] } = { w: 1600, h: 800, pixel: [0, 0, 0, 255] },
  act?: (modal: FigureComposerModal) => void,
): Promise<Shot> {
  let shot!: Shot;
  await withDom(async ({ window, document }) => {
    const ops: Op[] = [];
    const proto = window.HTMLCanvasElement.prototype as unknown as { getContext: unknown };
    proto.getContext = function (this: HTMLCanvasElement) {
      const main = 'composerPreview' in this.dataset;
      const props: Record<string, unknown> = {};
      return new Proxy(props, {
        set: (t, k, v) => ((t[k as string] = v), true),
        get: (t, k: string) => {
          if (k in t) return t[k];
          if (k === 'getImageData') return () => ({ data: Uint8ClampedArray.from({ length: 24 * 24 * 4 }, (_, i) => frame.pixel[i % 4]) });
          if (k === 'measureText') return (s: string) => ({ width: s.length * 7 });
          return (...a: unknown[]) => {
            if (main) ops.push([k, ...a]);
            return { addColorStop: (...s: unknown[]) => main && ops.push(['stop', ...s]) };
          };
        },
      });
    };
    const prevImage = globalThis.Image;
    globalThis.Image = class {
      naturalWidth = frame.w;
      naturalHeight = frame.h;
      onload: (() => void) | null = null;
      set src(_: string) { queueMicrotask(() => this.onload?.()); }
    } as unknown as typeof Image;
    const modal = new FigureComposerModal({
      getContext: () => ({
        scale: 'CGM', galaxyLabel: 'Halo m11b', suite: 'FIRE-2', bKpc: 42.5, rVirKpc: 210, redshift: 0, resolvingPower: '20000', snr: 30, spectraShown: 'Voigt absorption spectra',
        theme: 'dark', topIons: [], capture3dDataUrl: async () => PNG, view3d: () => VIEW,
        captureSpectraCanvas: () => null, captureAnalysisCanvas: () => null, ...over,
      }),
    });
    document.body.appendChild(modal.el);
    try {
      modal.open();
      await new Promise((r) => setTimeout(r, 30));
      ops.length = 0;
      if (act) act(modal);
      else modal.el.querySelector<HTMLInputElement>('[data-composer-title-input]')!.dispatchEvent(new Event('input'));
      shot = {
        ops: [...ops],
        texts: ops.filter((o) => o[0] === 'fillText').map((o) => String(o[1])),
        svg: modal.buildVectorSvg(),
        tex: modal.buildLatexSnippet(),
        caption: modal.el.querySelector<HTMLTextAreaElement>('[data-composer-caption-input]')!.value,
        live: modal.el.querySelector<HTMLElement>('[data-composer-preview]')!.dataset.hasLive3d ?? '',
      };
    } finally {
      modal.destroy();
      globalThis.Image = prevImage;
    }
  });
  return shot;
}

const barLabel = /^[\d.]+ (AU|pc|kpc|Mpc)( at view centre)?$/;
const svgBar = (svg: string): number | null => {
  const m = /<rect x="[\d.]+" y="[\d.]+" width="([\d.]+)" height="3" fill="#ffffff"/.exec(svg);
  return m ? Number(m[1]) : null;
};
const svgPanel = (svg: string): { w: number; h: number } => {
  const m = /data-panel="3d-stage"><rect x="[\d.]+" y="[\d.]+" width="([\d.]+)" height="([\d.]+)"/.exec(svg)!;
  return { w: Number(m[1]), h: Number(m[2]) };
};

describe('FigureComposerModal shows only what the app really made', () => {
  it('says what is missing in every empty panel, and draws nothing in its place', async () => {
    const s = await compose({ capture3dDataUrl: async () => null, topIons: [{ label: 'O VI 1032', logN: 14.3 }] });
    for (const line of Object.values(EMPTY)) {
      assert.ok(s.texts.includes(line), `preview: ${line}`);
      assert.ok(s.svg.includes(`>${line}</text>`), `SVG: ${line}`);
    }
    for (const op of ['createRadialGradient', 'createLinearGradient', 'lineTo', 'arc', 'drawImage']) {
      assert.ok(!s.ops.some((o) => o[0] === op), `an empty figure must not call ${op}`);
    }
    assert.ok(!s.texts.some((t) => barLabel.test(t)), 'no scale bar without a picture');
    assert.ok(!s.svg.includes('<image') && !s.svg.includes('Gradient') && svgBar(s.svg) === null);
    assert.ok(!/15\.8|13\.9/.test(s.texts.join() + s.svg), 'no invented columns');
    assert.ok(!s.caption.includes('Panels show'), s.caption);
  });

  it('takes a completely dark frame, and refuses a cleared WebGL buffer', async () => {
    const dark = await compose({}, { w: 1600, h: 800, pixel: [0, 0, 0, 255] });
    assert.ok(dark.ops.some((o) => o[0] === 'drawImage') && dark.svg.includes(`href="${PNG}"`), 'dark is a real view');
    assert.equal(dark.live, 'true');
    assert.ok(!dark.texts.includes(EMPTY.stage) && dark.caption.includes('Panels show the 3D view.'));
    const blank = await compose({}, { w: 1600, h: 800, pixel: [0, 0, 0, 0] });
    assert.ok(!blank.ops.some((o) => o[0] === 'drawImage') && !blank.svg.includes('<image'));
    assert.ok(blank.texts.includes(EMPTY.stage) && blank.svg.includes(EMPTY.stage));
  });

  it('shows a dark plot canvas as it is', async () => {
    const plot = () => Object.assign(document.createElement('canvas'), { width: 40, height: 30, toDataURL: () => PNG });
    const s = await compose({ capture3dDataUrl: async () => null, captureSpectraCanvas: plot, captureAnalysisCanvas: plot });
    assert.equal(s.ops.filter((o) => o[0] === 'drawImage').length, 2);
    assert.equal(s.svg.split('<image').length - 1, 2);
    assert.ok(s.caption.includes('Panels show Voigt absorption spectra and the analysis plot.'), s.caption);
  });

  it('sizes the scale bar from the camera of the frame and the crop, the same in both outputs', async () => {
    // a wide frame is cropped at its sides, a tall one above and below
    for (const [w, h] of [[1600, 800], [800, 1600]]) {
      const s = await compose({}, { w, h, pixel: [9, 9, 9, 255] });
      const drawn = s.ops.find((o) => o[0] === 'drawImage')!;
      const pxPerKpc = Number(drawn[5]) / 400;
      const at = s.ops.findIndex((o) => o[0] === 'fillText' && barLabel.test(String(o[1])));
      const kpc = parseFloat(String(s.ops[at][1]));
      assert.match(String(s.ops[at][1]), /^\d+ kpc at view centre$/);
      const rect = s.ops.slice(0, at).reverse().find((o) => o[0] === 'fillRect')!;
      assert.ok(Math.abs(Number(rect[3]) - kpc * pxPerKpc) < 0.01, `${w}x${h}: ${rect[3]} px for ${kpc} kpc`);
      const p = svgPanel(s.svg);
      const svgPerKpc = (h * Math.max(p.w / w, p.h / h)) / 400;
      assert.ok(Math.abs(svgBar(s.svg)! - kpc * svgPerKpc) < 0.01, `SVG ${w}x${h}`);
      assert.ok(s.svg.includes('preserveAspectRatio="xMidYMid slice"'), 'the SVG crops as the PNG does');
      assert.ok(s.svg.includes(`>${kpc} kpc at view centre</text>`));
    }
    const flat = await compose({ view3d: () => ({ ...VIEW, flat: true }) });
    assert.ok(flat.texts.some((t) => /^\d+ kpc$/.test(t)), 'an orthographic scale holds at every depth');
    const unknown = await compose({ view3d: () => ({ ...VIEW, heightKpc: null }) });
    assert.ok(unknown.svg.includes('<image') && svgBar(unknown.svg) === null && !unknown.texts.some((t) => barLabel.test(t)));
  });

  it('picks round lengths in a readable unit', () => {
    assert.deepEqual(roundScaleBar(2, 125), { px: 100, label: '50 kpc' });
    assert.deepEqual(roundScaleBar(0.01, 25), { px: 20, label: '2 Mpc' });
    assert.equal(roundScaleBar(1e4, 130).label, '10 pc');
    assert.match(roundScaleBar(1e8, 130).label, / AU$/);
  });

  it('draws the colour bar the frame came with, or none', async () => {
    const s = await compose({});
    assert.deepEqual(s.ops.filter((o) => o[0] === 'stop').slice(0, 2), [['stop', 0, 'rgb(1,2,3)'], ['stop', 1, 'rgb(250,240,230)']]);
    for (const t of [VIEW.field, '13.5', '21.5']) {
      assert.ok(s.texts.includes(t), `preview: ${t}`);
      assert.ok(s.svg.includes(`>${t}</text>`), `SVG: ${t}`);
    }
    assert.ok(s.svg.includes('stop-color="rgb(1,2,3)"'));
    assert.ok(s.svg.includes(`3D Field: ${VIEW.field}`), 'the summary names the field in the picture');
    const none = await compose({ view3d: () => null });
    assert.ok(none.svg.includes('<image') && !none.svg.includes('Gradient') && !none.svg.includes('3D Field'));
    assert.ok(!none.ops.some((o) => o[0] === 'createLinearGradient'));
  });

  it('says under the 3D view that its ions use an older model, only when they do', async () => {
    for (const note of [ION_CUBE_NOTE, '', undefined]) {
      const s = await compose({ note3d: note === undefined ? undefined : () => note });
      assert.equal(s.tex.includes(ION_CUBE_NOTE), Boolean(note), 'caption');
      for (const line of noteLines(ION_CUBE_NOTE)) {
        assert.equal(s.svg.includes(`>${line}</text>`), Boolean(note), line);
        assert.equal(s.texts.includes(line), Boolean(note), line);
      }
    }
    const empty = await compose({ capture3dDataUrl: async () => null, note3d: () => ION_CUBE_NOTE });
    assert.ok(!empty.tex.includes(ION_CUBE_NOTE), 'no picture, no line about it');
  });

  it('leaves out every number that is not known', async () => {
    const s = await compose({ bKpc: NaN, rVirKpc: NaN, redshift: NaN, resolvingPower: '', snr: NaN });
    for (const [where, text] of [['preview', s.texts.join('\n')], ['SVG', s.svg], ['caption', s.caption], ['LaTeX', s.tex]]) {
      assert.ok(!/R_?\\?_?200c|S\/N|NaN|\bb = |\bz = |\bR = |Virial|Impact|Spectrograph/.test(text), `${where}: ${text.slice(0, 400)}`);
    }
    const zero = await compose({ rVirKpc: 0, snr: 0, resolvingPower: '' });
    assert.ok(!/200c|S\/N|R = 0/.test(zero.texts.join() + zero.svg + zero.caption));
    const all = await compose({});
    for (const t of ['b = 42.5 kpc (0.20 R200c)', 'R200c = 210.0 kpc', 'R = 20000\u2003S/N = 30']) assert.ok(all.texts.includes(t) && all.svg.includes(t), t);
  });

  it('keeps a caption the user wrote', async () => {
    const s = await compose({}, undefined, (modal) => {
      const el = modal.el.querySelector<HTMLTextAreaElement>('[data-composer-caption-input]')!;
      el.value = 'My caption';
      el.dispatchEvent(new Event('input'));
      modal.el.querySelector<HTMLButtonElement>('[data-composer-layout="hero-1x2"]')!.click();
    });
    assert.equal(s.caption, 'My caption');
    assert.ok(s.tex.includes('My caption'));
  });
});

describe('the words beside the spectra panel', () => {
  it('names the loaded spectrum and one R per band in the caption, the summary and LaTeX', async () => {
    const s = await compose({
      captureSpectraCanvas: () => document.createElement('canvas'),
      spectraShown: 'the loaded spectrum Demo: SDSS J0910+1014', resolvingPower: '18000 (UV), 2500 (X-ray)',
    });
    assert.match(s.caption, /R = 18000 \(UV\), 2500 \(X-ray\), S\/N = 30/);
    assert.match(s.caption, /and the loaded spectrum Demo: SDSS J0910\+1014\.$/);
    assert.match(s.tex, /the loaded spectrum Demo: SDSS J0910\+1014/);
    assert.ok(!s.caption.includes('Voigt') && s.svg.includes('R = 18000 (UV), 2500 (X-ray)'));
  });
});

describe('the 3D page says what its captured frame shows', () => {
  const withViewer = async (
    run: (viewer: Record<string, unknown>, leg: HTMLElement, capture: () => Promise<Record<string, unknown>>) => Promise<void> | void,
  ): Promise<void> => {
    await withDom(async ({ document }) => {
      const el = document.createElement('div');
      el.innerHTML = '<div class="v3d-leg"><div class="ttl">log₁₀ N(H I)\n [cm⁻²]</div><div class="bar"></div></div>';
      const leg = el.querySelector<HTMLElement>('.v3d-leg')!;
      Object.defineProperty(leg.querySelector('.bar'), 'style', { value: { background: 'linear-gradient(90deg, rgb(1, 2, 3) 0%, rgb(4, 5, 6) 50%, rgb(7, 8, 9) 100%)' } });
      const viewer: Record<string, unknown> = {
        el,
        canvas: { width: 80, height: 40, toDataURL: () => PNG },
        hVis: () => 150,
        projectionMode: 'persp',
        getFieldLegend: () => ({ lo: 13.5, hi: 21.5, isLog: true }),
        getPostFxState: () => ({ exposure: 1, contrast: 1, saturation: 1, toneMapping: 'linear', bloomStrength: 0, vignette: 0, backdrop: 'deep-space' }),
        getSceneSnapshot: () => ({ transferFunction2dPreset: null }),
      };
      const capture = async () => {
        const sent: Array<Record<string, unknown>> = [];
        // a stage overlay is no 3D view: it must never stand in for the viewer's own canvas
        const stage = document.createElement('div');
        stage.appendChild(Object.assign(document.createElement('canvas'), { width: 80, height: 40, toDataURL: () => PNG }));
        const bridge = createStudioHostBridge({ getViewer: () => viewer, getStageEl: () => stage, postToParent: (m: Record<string, unknown>) => sent.push(m), isCancelled: () => false });
        bridge.handleStudioMessage({ type: 'cgs:capture-frame', requestId: 'c' });
        await new Promise((r) => setTimeout(r, 10));
        return sent.find((m) => m.type === 'cgs:capture-frame-result')!;
      };
      await run(viewer, leg, capture);
    });
  };

  it('sends height, projection, field and bar with the picture', async () => {
    await withViewer(async (viewer, _leg, capture) => {
      const msg = await capture();
      assert.equal(msg.dataUrl, PNG);
      assert.deepEqual(readCapturedView(msg.view), {
        heightKpc: 300,
        flat: false,
        field: 'log₁₀ N(H I) [cm⁻²]',
        bar: { lo: 13.5, hi: 21.5, isLog: true, signed: false, stops: [[0, 'rgb(1,2,3)'], [0.5, 'rgb(4,5,6)'], [1, 'rgb(7,8,9)']] },
      });
      viewer.projectionMode = 'ortho';
      assert.equal(frameView(viewer).flat, true);
    });
  });

  it('sends no bar when no single bar describes the picture', async () => {
    await withViewer((viewer, leg) => {
      assert.equal(frameView(viewer, true).bar, null, 'another layer over the gas');
      const fx = viewer.getPostFxState;
      viewer.getPostFxState = () => ({ exposure: 1.2 });
      assert.equal(frameView(viewer).bar, null, 'changed exposure');
      viewer.getPostFxState = fx;
      viewer.getSceneSnapshot = () => ({ transferFunction2dPreset: 'thor' });
      assert.equal(frameView(viewer).bar, null, '2D transfer function');
      viewer.getSceneSnapshot = () => ({});
      assert.ok(frameView(viewer).bar);
      leg.querySelector<HTMLElement>('.bar')!.hidden = true;
      assert.deepEqual([frameView(viewer).bar, frameView(viewer).field], [null, ''], 'gas layer off');
    });
  });

  it('gives no picture without a viewer canvas or with a lost GPU context', async () => {
    await withViewer(async (viewer, _leg, capture) => {
      viewer.renderer = { getContext: () => ({ isContextLost: () => true }) };
      assert.equal((await capture()).dataUrl, null, 'lost context');
      viewer.renderer = { getContext: () => ({ isContextLost: () => false }) };
      assert.equal((await capture()).dataUrl, PNG);
      viewer.species = null;
      assert.equal((await capture()).dataUrl, null, 'the first cube is still loading');
      viewer.species = 'nH';
      assert.equal((await capture()).dataUrl, PNG);
      delete viewer.canvas;
      assert.equal((await capture()).dataUrl, null, 'no viewer canvas');
    });
  });

  it('reads anything malformed as unknown', () => {
    const none = { heightKpc: null, flat: false, field: '', bar: null };
    for (const raw of [undefined, null, 'x', {}, { heightKpc: '300', bar: { lo: 1, hi: 1, stops: [] } }, { heightKpc: -1, bar: { lo: null, hi: 5, stops: VIEW.bar!.stops } }]) {
      assert.deepEqual(readCapturedView(raw), none);
    }
    assert.equal(readCapturedView({ bar: { ...VIEW.bar, stops: [[0, 'rgb(1,2,3)'], [1, 'url(x)']] } }).bar, null);
  });
});
