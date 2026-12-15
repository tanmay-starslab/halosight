// Worker for the cube loader (fix-ui FE-10): WebP atlas parts -> createImageBitmap -> OffscreenCanvas -> atlasToRaw ->
// sha256, off the main thread. In: {id, blobs, n, kind}; out: {id, raw (ArrayBuffer, transferred), sha} or {id, error}.
import {decodeAtlas} from "./vizload.js?v=20261124c";
let q = Promise.resolve();
self.onmessage = ev => { const {id, blobs, n, kind} = ev.data;
  q = q.then(async () => {
    try { const {raw, sha, gl} = await decodeAtlas(blobs, n, kind); self.postMessage({id, raw: raw.buffer, sha, gl}, [raw.buffer]); }
    catch (x) { self.postMessage({id, error: String(x && x.message || x)}); }
  }); };
