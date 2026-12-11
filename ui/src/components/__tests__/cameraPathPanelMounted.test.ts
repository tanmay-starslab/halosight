/**
 * Mounted replacement for the RenderStudioPanel greps in cameraPath.test.ts: the real panel is
 * mounted in happy-dom; keys are added through the viewer request, and Render Movie streams
 * frames to the movie routes. The viewer iframe, `unified3d` bridge and Rust routes stay source
 * checks in cameraPath.test.ts.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { withDom } from '../../test/domHarness';
import { MOVIE_FPS, MOVIE_SIZES, RenderStudioPanel, type RenderStudioHost } from '../RenderStudioPanel';

const pose = (x: number) => ({ position: [x, 0, 10], target: [0, 0, 0], up: [0, 1, 0], fov: 50 });

async function until(pred: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 400 && !pred(); i++) await new Promise((r) => setTimeout(r, 10));
  assert.ok(pred(), `timed out waiting for ${what}`);
}

describe('Render Studio camera path and movie controls (mounted)', () => {
  it('renders add, list, size and fps controls with tooltips, and options from the movie tables', async () => {
    await withDom(async ({ document }) => {
      const host: RenderStudioHost = {
        applyRenderStudio() {}, applyStudioCamera() {}, applyStudioPostFx() {}, applyStudioClip() {},
      };
      const panel = new RenderStudioPanel(host);
      document.body.appendChild(panel.el);
      try {
        for (const a of ['data-rs-campath-add', 'data-rs-campath-list', 'data-rs-movie-render', 'data-rs-movie-size', 'data-rs-movie-fps']) {
          assert.ok(panel.el.querySelector(`[${a}]`), `${a} must render`);
        }
        for (const a of ['data-rs-campath-add', 'data-rs-movie-render', 'data-rs-movie-size', 'data-rs-movie-fps']) {
          const el = panel.el.querySelector<HTMLElement>(`[${a}]`)!;
          assert.ok(el.dataset.tooltip, `${a} needs data-tooltip`);
          assert.equal(el.getAttribute('title'), null);
          assert.equal(el.dataset.cursor, 'pointer');
        }
        const sizes = Array.from(panel.el.querySelectorAll<HTMLOptionElement>('[data-rs-movie-size] option')).map((o) => o.value);
        const fps = Array.from(panel.el.querySelectorAll<HTMLOptionElement>('[data-rs-movie-fps] option')).map((o) => o.value);
        assert.deepEqual(sizes, MOVIE_SIZES.map((m) => m.id));
        assert.deepEqual(fps, MOVIE_FPS.map(String));
        // without a viewer the render button reports it instead of failing silently
        panel.el.querySelector<HTMLButtonElement>('[data-rs-movie-render]')!.click();
        await until(() => /Not available/.test(panel.el.textContent ?? ''), 'no-viewer status');
      } finally {
        panel.dispose();
      }
    });
  });

  it('adds keys from the viewer pose, then Render Movie posts every frame, finishes the job and ends the movie', async () => {
    await withDom(async ({ document }) => {
      const viewerCalls: string[] = [];
      let poseNo = 0;
      const host: RenderStudioHost = {
        applyRenderStudio() {}, applyStudioCamera() {}, applyStudioPostFx() {}, applyStudioClip() {},
        async requestViewer(type) {
          viewerCalls.push(type);
          if (type === 'cgs:camera-pose') return { pose: pose(++poseNo) };
          if (type === 'cgs:movie-frame') return { png: new ArrayBuffer(8) };
          return {};
        },
      };
      const fetched: string[] = [];
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input instanceof Request ? input.url : input);
        fetched.push(url.replace(/^https?:\/\/[^/]+/, '').split('?')[0]);
        if (url.includes('/api/movie/finish')) {
          const frames = fetched.filter((u) => u === '/api/movie/frame').length;
          return new Response(JSON.stringify({ dir: '/tmp/m', frames, ffmpeg: false, mp4: false }), { status: 200 });
        }
        return new Response('{}', { status: 200 });
      }) as typeof fetch;
      const panel = new RenderStudioPanel(host);
      document.body.appendChild(panel.el);
      try {
        const render = panel.el.querySelector<HTMLButtonElement>('[data-rs-movie-render]')!;
        render.click();
        await until(() => /Add two or more keys/.test(panel.el.textContent ?? ''), 'one-key guard');
        assert.equal(viewerCalls.includes('cgs:movie-frame'), false, 'no frames are requested without two keys');

        const add = panel.el.querySelector<HTMLButtonElement>('[data-rs-campath-add]')!;
        add.click();
        add.click();
        await until(() => panel.el.querySelectorAll('[data-rs-campath-key]').length === 2, 'two key rows');

        render.click();
        await until(() => viewerCalls.includes('cgs:movie-end'), 'movie end');
        assert.ok(viewerCalls.filter((t) => t === 'cgs:movie-frame').length > 1);
        assert.equal(fetched.filter((u) => u === '/api/movie/frame').length, viewerCalls.filter((t) => t === 'cgs:movie-frame').length);
        assert.ok(fetched.includes('/api/movie/finish'));
        assert.match(panel.el.textContent ?? '', /PNG frames in \/tmp\/m/);
        assert.equal(render.textContent, 'Render Movie');
      } finally {
        globalThis.fetch = origFetch;
        panel.dispose();
      }
    });
  });

  it('downloads the MP4 from /api/movie/mp4 when the server reports one', async () => {
    await withDom(async ({ document }) => {
      const host: RenderStudioHost = {
        applyRenderStudio() {}, applyStudioCamera() {}, applyStudioPostFx() {}, applyStudioClip() {},
        async requestViewer(type) {
          if (type === 'cgs:camera-pose') return { pose: pose(1) };
          if (type === 'cgs:movie-frame') return { png: new ArrayBuffer(8) };
          return {};
        },
      };
      const fetched: string[] = [];
      let frames = 0;
      const origFetch = globalThis.fetch;
      const origCreate = URL.createObjectURL;
      URL.createObjectURL = (() => 'blob:test') as typeof URL.createObjectURL;
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const path = String(input instanceof Request ? input.url : input).replace(/^https?:\/\/[^/]+/, '').split('?')[0];
        fetched.push(path);
        if (path === '/api/movie/frame') frames++;
        if (path === '/api/movie/finish') return new Response(JSON.stringify({ dir: '/tmp/m', frames, ffmpeg: true, mp4: true }), { status: 200 });
        if (path === '/api/movie/mp4') return new Response(new Blob(['mp4']), { status: 200 });
        return new Response('{}', { status: 200 });
      }) as typeof fetch;
      const panel = new RenderStudioPanel(host);
      document.body.appendChild(panel.el);
      try {
        const add = panel.el.querySelector<HTMLButtonElement>('[data-rs-campath-add]')!;
        add.click();
        add.click();
        await until(() => panel.el.querySelectorAll('[data-rs-campath-key]').length === 2, 'two key rows');
        panel.el.querySelector<HTMLButtonElement>('[data-rs-movie-render]')!.click();
        await until(() => /Saved MP4/.test(panel.el.textContent ?? ''), 'MP4 saved status');
        assert.ok(fetched.includes('/api/movie/mp4'), 'mp4 route must be requested');
      } finally {
        globalThis.fetch = origFetch;
        URL.createObjectURL = origCreate;
        panel.dispose();
      }
    });
  });
});
