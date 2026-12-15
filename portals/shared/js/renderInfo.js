// What this page really runs on, for Help > Copy Diagnostics and the Render info readout. Built to answer questions about
// webviews we cannot test (WKWebView): the GPU strings, which decode paths exist, and whether an RGBA WebP keeps the RGB
// under alpha 0 (the hosted star cubes rely on it). Nothing here changes rendering.
/* 2x1 lossless RGBA WebP: pixel 0 = (200, 100, 50, alpha 0), pixel 1 = (10, 20, 30, 255) */
export const PREMUL_WEBP = "UklGRiIAAABXRUJQVlA4TBUAAAAvAQAAEA9wCqgr+J7CY/+DBxnR/wAA";
export const PREMUL_RGB = [200, 100, 50];

/* true when pixel 0 kept its RGB, false when it was zeroed (premultiplied), null when the test could not run */
export function rgbSurvived(px) {
  if (!px || px.length < 4) return null;
  return PREMUL_RGB.every((v, i) => px[i] === v);
}

async function premultiplyTest(imageData) {
  const out = {gl: null, canvas2d: null};
  try {
    const bin = atob(PREMUL_WEBP), u8 = Uint8Array.from(bin, c => c.charCodeAt(0)), blob = new Blob([u8], {type: "image/webp"});
    const px = await imageData(blob);                        // the loader's own path: GL readback when GL exists, else 2D canvas
    out[px.viaGL ? "gl" : "canvas2d"] = rgbSurvived(px);
    if (px.viaGL) {                                          // and the plain 2D canvas, to show what the fallback would have lost
      const bmp = await createImageBitmap(blob, {colorSpaceConversion: "none", premultiplyAlpha: "none"});
      const g = Object.assign(document.createElement("canvas"), {width: 2, height: 1}).getContext("2d", {willReadFrequently: true});
      g.drawImage(bmp, 0, 0); out.canvas2d = rgbSurvived(g.getImageData(0, 0, 2, 1).data);
    }
  } catch (x) { out.error = String(x?.message || x).slice(0, 80); }
  return out;
}

function workerGl() {
  return new Promise(res => {
    let w, t;
    const done = v => { clearTimeout(t); try { w?.terminate(); } catch { /* gone */ } res(v); };
    try {
      const src = "onmessage = () => { try { postMessage(!!new OffscreenCanvas(1, 1).getContext('webgl2')); } catch { postMessage(false); } };";
      w = new Worker(URL.createObjectURL(new Blob([src], {type: "text/javascript"})));
      w.onmessage = e => done(!!e.data); w.onerror = () => done(null); t = setTimeout(() => done(null), 3000); w.postMessage(0);
    } catch { res(null); }
  });
}

/* imageData: vizload.imageData, passed in so the test runs the loader's own decode */
export async function probeRenderEnv(gl, imageData) {
  const dbg = gl?.getExtension?.("WEBGL_debug_renderer_info"), p = n => { try { return String(gl.getParameter(n)); } catch { return ""; } };
  let main = null;
  try { main = typeof OffscreenCanvas === "undefined" ? false : !!new OffscreenCanvas(1, 1).getContext("webgl2"); } catch { main = false; }
  return {
    gl: {renderer: dbg ? p(dbg.UNMASKED_RENDERER_WEBGL) : p(gl?.RENDERER), vendor: dbg ? p(dbg.UNMASKED_VENDOR_WEBGL) : p(gl?.VENDOR), unmasked: !!dbg,
      version: p(gl?.VERSION), max3d: Number(p(gl?.MAX_3D_TEXTURE_SIZE)) || 0},
    offscreen: {canvas: typeof OffscreenCanvas !== "undefined", webgl2: main, workerWebgl2: typeof Worker === "undefined" ? false : await workerGl()},
    premultiply: await premultiplyTest(imageData),
  };
}
