/**
 * Self-contained offline HTML of the 3D View (Render Studio export card, 88B).
 *
 * The cube is the half-resolution byte copy the CGM viewer keeps for its transfer-function histograms
 * (`getExportCube` in portals/cgm/js/viewer3d.js): codes 1..255 encode log10 of the field linearly over
 * [vmin, vmax] (code 0 = no gas), the same decoding as raymarch.js `dec`. The page carries its own WebGL2
 * raymarcher (no three.js, no network), decodes each of the 8 neighbouring voxels to linear values before
 * trilinear weighting (as the viewer's exact path does), and composites front to back with the viewer's default
 * volume ramp (raymarch.js: a = 1 - exp(-kappa x^2 h), kappa = volK opacity^2 per kpc, colour gain volGain) over the
 * field's volume window. Exported voxel j is centred where half2 sampled it (j + 0.5 / stride), and an L0 cube keeps the
 * live view's r_mask sphere (gas beyond it is zero) and its limb vignette. Not included: a 2D/custom TF, the star layer
 * and post-FX; an orthographic live view is exported as a perspective one.
 */

export interface ExportCube {
  n: number;
  half: number;
  level: string;
  data: Uint8Array;
  /** Full-level voxels per exported voxel: the point-sampled voxel j is centred at j + 0.5 / stride (half2 keeps voxel 2j). */
  stride: number;
  /** Radius (kpc) beyond which the live raymarcher zeroes L0 gas (uMask0); 0 for the L1 box. */
  mask: number;
  field: string;
  label: string;
  units: string;
  vmin: number;
  vmax: number;
  lo: number;
  hi: number;
  opacity: number;
  volK: number;
  volGain: number;
  cmap: string;
  lut: Uint8Array;
  camera: { pos: number[]; target: number[]; up: number[]; fov: number };
  galaxy: { sim: string; id: string | number; z: number | null };
  /** What the reader must know about the cube's ion model; empty for gas fields. */
  note?: string;
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const vec3 = (v: unknown): v is number[] => Array.isArray(v) && v.length === 3 && v.every(finite);
const isRecord = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);
const ownGet = (obj: Record<string, unknown>, key: string): unknown =>
  Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : undefined;
const safeStr = (value: unknown, fallback = ''): string => {
  if (value === null || value === undefined || typeof value === 'symbol') return fallback;
  if (typeof value === 'string') return value;
  try {
    return String(value);
  } catch {
    return fallback;
  }
};

function validateCamera(raw: unknown): ExportCube['camera'] | null {
  if (!isRecord(raw)) return null;
  const pos = ownGet(raw, 'pos');
  const target = ownGet(raw, 'target');
  const up = ownGet(raw, 'up');
  const fov = ownGet(raw, 'fov');
  if (!vec3(pos) || !vec3(target) || !vec3(up) || !finite(fov)) return null;
  if (!(fov > 0 && fov < 180)) return null;
  const upLen = Math.hypot(up[0], up[1], up[2]);
  if (!(Number.isFinite(upLen) && upLen > 0)) return null;
  return { pos: [pos[0], pos[1], pos[2]], target: [target[0], target[1], target[2]], up: [up[0], up[1], up[2]], fov };
}

function validateCubeCore(c: Record<string, unknown>): {
  n: number;
  half: number;
  data: Uint8Array;
  stride: number;
  mask: number;
  vmin: number;
  vmax: number;
  lo: number;
  hi: number;
  opacity: number;
  volK: number;
  volGain: number;
  lut: Uint8Array;
  camera: ExportCube['camera'];
} | string {
  const n = ownGet(c, 'n');
  if (!finite(n) || !Number.isInteger(n) || n < 8 || n > 256) return 'Cube size is out of range';
  const data = ownGet(c, 'data');
  if (!(data instanceof Uint8Array) || data.length !== n * n * n) return 'Cube data does not match its size';
  const lut = ownGet(c, 'lut');
  if (!(lut instanceof Uint8Array) || lut.length !== 1024) return 'Colour map is missing';
  const half = ownGet(c, 'half');
  const vmin = ownGet(c, 'vmin');
  const vmax = ownGet(c, 'vmax');
  const lo = ownGet(c, 'lo');
  const hi = ownGet(c, 'hi');
  const opacity = ownGet(c, 'opacity');
  const volK = ownGet(c, 'volK');
  const volGain = ownGet(c, 'volGain');
  const stride = ownGet(c, 'stride');
  const mask = ownGet(c, 'mask');
  if (![half, vmin, vmax, lo, hi, opacity, volK, volGain, stride, mask].every(finite)) {
    return 'Cube metadata is incomplete';
  }
  const nHalf = half as number;
  const nVmin = vmin as number;
  const nVmax = vmax as number;
  const nLo = lo as number;
  const nHi = hi as number;
  const nOpacity = opacity as number;
  const nVolK = volK as number;
  const nVolGain = volGain as number;
  const nStride = stride as number;
  const nMask = mask as number;
  if (!Number.isInteger(nStride) || nStride < 1 || nMask < 0) return 'Cube metadata is incomplete';
  if (!(nVmax > nVmin) || !(nHalf > 0) || !Number.isFinite(2 * nHalf)) return 'Cube metadata is incomplete';
  if (nOpacity < 0 || nVolK < 0 || nVolGain < 0) return 'Cube metadata is incomplete';
  if (!Number.isFinite(nVolK * nOpacity * nOpacity)) return 'Cube metadata is incomplete';
  const camera = validateCamera(ownGet(c, 'camera'));
  if (!camera) return 'Camera is missing';
  return {
    n,
    half: nHalf,
    data,
    stride: nStride,
    mask: nMask,
    vmin: nVmin,
    vmax: nVmax,
    lo: nLo,
    hi: nHi,
    opacity: nOpacity,
    volK: nVolK,
    volGain: nVolGain,
    lut,
    camera,
  };
}

/** Validate the cross-frame payload; returns the cube or a short reason it cannot be exported. */
export function parseExportCube(raw: unknown): ExportCube | string {
  if (!isRecord(raw)) return 'The 3D view did not answer';
  const errorMsg = ownGet(raw, 'error');
  if (typeof errorMsg === 'string' && errorMsg.trim().length > 0) return errorMsg;
  const core = validateCubeCore(raw);
  if (typeof core === 'string') return core;
  const hi = Math.max(core.hi, core.lo + Math.max(1e-6, Math.abs(core.lo) * 1e-12));
  if (!Number.isFinite(hi) || !(hi > core.lo)) return 'Cube metadata is incomplete';
  const gRaw = ownGet(raw, 'galaxy');
  const g = isRecord(gRaw) ? gRaw : {};
  const gId = ownGet(g, 'id');
  const gZ = ownGet(g, 'z');
  const field = safeStr(ownGet(raw, 'field'));
  const labelRaw = ownGet(raw, 'label');
  const note = safeStr(ownGet(raw, 'note'));
  return {
    n: core.n,
    half: core.half,
    level: safeStr(ownGet(raw, 'level')),
    data: core.data,
    stride: core.stride,
    mask: core.mask,
    field,
    label: safeStr(labelRaw, field),
    units: safeStr(ownGet(raw, 'units')),
    vmin: core.vmin,
    vmax: core.vmax,
    lo: core.lo,
    hi,
    opacity: core.opacity,
    volK: core.volK,
    volGain: core.volGain,
    cmap: safeStr(ownGet(raw, 'cmap')),
    lut: core.lut,
    camera: core.camera,
    galaxy: {
      sim: safeStr(ownGet(g, 'sim')),
      id: typeof gId === 'number' ? (Number.isFinite(gId) ? gId : '') : safeStr(gId),
      z: finite(gZ) ? gZ : null,
    },
    ...(note ? { note } : {}),
  };
}

function toBase64(bytes: Uint8Array): string {
  // Chunk at a multiple of 3 (24 KiB) so each slice base64-encodes without mid-stream '=' padding
  // and without allocating an intermediate number[] via Array.from or a huge binary string.
  const chunks: string[] = [];
  for (let i = 0; i < bytes.length; i += 0x6000) {
    chunks.push(btoa(String.fromCharCode.apply(null, bytes.subarray(i, i + 0x6000) as unknown as number[])));
  }
  return chunks.join('');
}

const escHtml = (s: unknown) =>
  safeStr(s).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch] as string);

/** Escaped units with exponents as superscripts (cm^-3 -> cm<sup>-3</sup>). */
const unitsHtml = (u: unknown) => escHtml(u).replace(/\^\{?(-?\d+(?:\.\d+)?)\}?/g, '<sup>$1</sup>');

export function offlineVolumeFilename(c: ExportCube): string {
  const rec = isRecord(c) ? c : {};
  const gRaw = ownGet(rec, 'galaxy');
  const g = isRecord(gRaw) ? gRaw : {};
  const sim = safeStr(ownGet(g, 'sim'));
  const idRaw = ownGet(g, 'id');
  const id = typeof idRaw === 'number' && !Number.isFinite(idRaw) ? '' : safeStr(idRaw);
  const field = safeStr(ownGet(rec, 'field'));
  const slug = `${sim}-${id}-${field}`
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/\.{2,}/g, '-')
    .replace(/^[._-]+|[._-]+$/g, '')
    .slice(0, 120)
    .replace(/[._-]+$/g, '');
  return `halosight-3d-${slug || 'view'}.html`;
}

export function buildOfflineVolumeHtml(c: ExportCube): string {
  if (!isRecord(c)) {
    throw new Error('Cannot build offline HTML from an invalid export cube');
  }
  const core = validateCubeCore(c);
  if (typeof core === 'string' || !(core.hi > core.lo)) {
    throw new Error('Cannot build offline HTML from an invalid export cube');
  }
  const gRaw = ownGet(c, 'galaxy');
  const g = isRecord(gRaw) ? gRaw : {};
  const sim = safeStr(ownGet(g, 'sim'));
  const gIdRaw = ownGet(g, 'id');
  const gId =
    typeof gIdRaw === 'number'
      ? Number.isFinite(gIdRaw)
        ? String(gIdRaw)
        : ''
      : gIdRaw !== null && gIdRaw !== undefined && gIdRaw !== ''
        ? safeStr(gIdRaw)
        : '';
  const gZ = ownGet(g, 'z');
  const label = safeStr(ownGet(c, 'label'));
  const units = safeStr(ownGet(c, 'units'));
  const level = safeStr(ownGet(c, 'level'));
  const note = safeStr(ownGet(c, 'note'));
  const cmap = safeStr(ownGet(c, 'cmap'));
  const meta = {
    n: core.n,
    half: core.half,
    stride: core.stride,
    mask: core.mask,
    vmin: core.vmin,
    vmax: core.vmax,
    lo: core.lo,
    hi: core.hi,
    opacity: core.opacity,
    volK: core.volK,
    volGain: core.volGain,
    camera: core.camera,
  };
  const title = [sim, gId, label].filter(Boolean).join(' ');
  const z = finite(gZ) ? `, z = ${gZ.toFixed(2)}` : '';
  const caption =
    `Volume render of log<sub>10</sub> ${escHtml(label)}${units ? ` [${unitsHtml(units)}]` : ''}, window ` +
    `${core.lo.toFixed(2)} to ${core.hi.toFixed(2)}${escHtml(z)}`;
  const provenance =
    `Gas only, ${core.n}<sup>3</sup> voxels over ${(2 * core.half).toFixed(0)} kpc (level ${escHtml(level)}, ` +
    `downsampled from the live view), colour map ${escHtml(cmap)}. Drag to rotate, scroll to zoom.${note ? ` ${escHtml(note)}` : ''}`;
  const metaJson = JSON.stringify(meta)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escHtml(title || 'HaloSight 3D View')}</title>
<style>
html,body{margin:0;height:100%;background:#171717;color:#e8e6e3;font:13px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif;overflow:hidden}
canvas{display:block;width:100vw;height:100vh;touch-action:none;cursor:grab}
.cap{position:fixed;left:14px;bottom:12px;max-width:min(560px,calc(100vw - 28px));background:rgba(23,23,23,.78);border:1px solid #2a2a2a;border-radius:8px;padding:8px 10px}
.cap .p{color:#a8a39b;font-size:12px}
.err{position:fixed;inset:0;display:none;align-items:center;justify-content:center;padding:24px;text-align:center}
</style>
</head>
<body>
<canvas id="v" aria-label="${escHtml(title || '3D view')}"></canvas>
<div class="cap"><div>${caption}</div><div class="p">${provenance}</div></div>
<div class="err" id="err">This file needs a browser with WebGL2.</div>
<script id="meta" type="application/json">${metaJson}</script>
<script id="cube" type="application/octet-stream">${toBase64(core.data)}</script>
<script id="lut" type="application/octet-stream">${toBase64(core.lut)}</script>
<script>
(function () {
  "use strict";
  var errEl = document.getElementById("err");
  function showErr(msg) {
    if (!errEl) return;
    errEl.textContent = msg;
    errEl.style.display = "flex";
  }
  try {
  var M = JSON.parse(document.getElementById("meta").textContent);
  var b64 = function (id) { var s = atob(document.getElementById(id).textContent.trim()), a = new Uint8Array(s.length);
    for (var i = 0; i < s.length; i++) a[i] = s.charCodeAt(i); return a; };
  var cv = document.getElementById("v"), gl = cv.getContext("webgl2", {antialias: false, preserveDrawingBuffer: true});
  if (!gl) { showErr("This file needs a browser with WebGL2."); return; }
  cv.addEventListener("webglcontextlost", function (e) { e.preventDefault(); showErr("3D WebGL2 context was lost."); });
  var VS = "#version 300 es\\nout vec2 vUv;void main(){vec2 p=vec2(float((gl_VertexID<<1)&2),float(gl_VertexID&2));vUv=p;gl_Position=vec4(p*2.0-1.0,0.0,1.0);}";
  var FS = "#version 300 es\\nprecision highp float;precision highp usampler3D;" +
    "uniform usampler3D uVol;uniform sampler2D uLut;uniform vec3 uEye,uFwd,uRight,uUp;uniform float uTanF,uAsp,uH,uN,uK,uG;" +
    "uniform vec2 uR,uW;uniform float uO,uM;in vec2 vUv;out vec4 o;" +
    "float dec(uint q){return q==0u?0.0:exp2(3.321928094887362*(uR.x+(float(q)-1.0)*(uR.y-uR.x)/254.0));}" +
    "float samp(vec3 p){if(uM>0.0&&length(p)>uM)return 0.0;vec3 g=(p/(2.0*uH)+0.5)*uN-uO;vec3 f=fract(g);ivec3 b=ivec3(floor(g)),hi=ivec3(int(uN)-1);float v=0.0;" +
    "for(int i=0;i<8;i++){ivec3 d=ivec3(i&1,(i>>1)&1,(i>>2)&1);vec3 w=mix(1.0-f,f,vec3(d));" +
    "v+=w.x*w.y*w.z*dec(texelFetch(uVol,clamp(b+d,ivec3(0),hi),0).r);}return v;}" +
    "void main(){vec2 s=vUv*2.0-1.0;vec3 rd=normalize(uFwd+s.x*uTanF*uAsp*uRight+s.y*uTanF*uUp);" +
    "vec3 rds=mix(rd,vec3(1e-7),lessThan(abs(rd),vec3(1e-7))),inv=1.0/rds,t0=(-uH-uEye)*inv,t1=(uH-uEye)*inv,tn=min(t0,t1),tf=max(t0,t1);" +
    "float a=max(max(max(tn.x,tn.y),tn.z),0.0),e=min(min(tf.x,tf.y),tf.z);vec3 bg=vec3(0.0902);if(e<=a){o=vec4(bg,1.0);return;}" +
    "float vox=2.0*uH/uN,dt=0.5*vox;vec3 c=vec3(0.0);float al=0.0;" +
    "for(int i=0;i<2048;i++){float t=a+(float(i)+0.5)*dt;if(t>e||al>0.995)break;float v=samp(uEye+t*rd);if(v<=0.0)continue;" +
    "float x=clamp((log2(v)*0.30102999566398120-uW.x)/(uW.y-uW.x),0.0,1.0);if(x<=0.0)continue;" +
    "vec3 col=texture(uLut,vec2((x*255.0+0.5)/256.0,0.5)).rgb;float sa=1.0-exp(-uK*x*x*dt);c+=(1.0-al)*sa*col;al+=(1.0-al)*sa;}" +
    "vec3 g=min(c*uG,vec3(1.0))+(1.0-al)*bg;if(uM>0.0)g=mix(bg,g,1.0-smoothstep(0.75*uM,uM,length(cross(uEye,rd))));o=vec4(g,1.0);}";
  function sh(t, src) { var s = gl.createShader(t); gl.shaderSource(s, src); gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) || "Shader compile failed"); return s; }
  var pr = gl.createProgram(); gl.attachShader(pr, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(pr, sh(gl.FRAGMENT_SHADER, FS));
  gl.linkProgram(pr); if (!gl.getProgramParameter(pr, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(pr) || "Program link failed");
  gl.useProgram(pr); gl.bindVertexArray(gl.createVertexArray());
  var n = M.n, vol = gl.createTexture(); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_3D, vol);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.texImage3D(gl.TEXTURE_3D, 0, gl.R8UI, n, n, n, 0, gl.RED_INTEGER, gl.UNSIGNED_BYTE, b64("cube"));
  [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER].forEach(function (k) { gl.texParameteri(gl.TEXTURE_3D, k, gl.NEAREST); });
  var lt = gl.createTexture(); gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, lt);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 256, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, b64("lut"));
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  var U = function (k) { return gl.getUniformLocation(pr, k); };
  gl.uniform1i(U("uVol"), 0); gl.uniform1i(U("uLut"), 1);
  gl.uniform1f(U("uH"), M.half); gl.uniform1f(U("uN"), n); gl.uniform1f(U("uK"), M.volK * M.opacity * M.opacity); gl.uniform1f(U("uG"), M.volGain);
  gl.uniform1f(U("uO"), 0.5 / M.stride); gl.uniform1f(U("uM"), M.mask);
  gl.uniform2f(U("uR"), M.vmin, M.vmax); gl.uniform2f(U("uW"), M.lo, M.hi);
  var sub = function (a, b) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; };
  var crs = function (a, b) { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; };
  var nrm = function (a) { var l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
  var C = M.camera, tgt = C.target, off = sub(C.pos, tgt), up0 = nrm(C.up);
  var r = Math.hypot(off[0], off[1], off[2]) || 3 * M.half;
  /* orbit about the target in the frame of the exported up vector */
  var ex = nrm(crs(up0, Math.abs(up0[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0])), ey = crs(up0, ex);
  var dirL = nrm([off[0] * ex[0] + off[1] * ex[1] + off[2] * ex[2], off[0] * ey[0] + off[1] * ey[1] + off[2] * ey[2],
    off[0] * up0[0] + off[1] * up0[1] + off[2] * up0[2]]);
  var az = Math.atan2(dirL[1], dirL[0]), el = Math.asin(Math.max(-1, Math.min(1, dirL[2])));
  function draw() {
    var dpr = Math.min(window.devicePixelRatio || 1, 2), w = Math.max(1, Math.round(cv.clientWidth * dpr)), h = Math.max(1, Math.round(cv.clientHeight * dpr));
    if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
    gl.viewport(0, 0, w, h);
    var ce = Math.cos(el), dl = [ce * Math.cos(az), ce * Math.sin(az), Math.sin(el)];
    var d = [0, 1, 2].map(function (i) { return dl[0] * ex[i] + dl[1] * ey[i] + dl[2] * up0[i]; });
    var eye = [tgt[0] + r * d[0], tgt[1] + r * d[1], tgt[2] + r * d[2]];
    var fwd = nrm(sub(tgt, eye)), right = nrm(crs(fwd, up0)), up = crs(right, fwd);
    gl.uniform3fv(U("uEye"), eye); gl.uniform3fv(U("uFwd"), fwd); gl.uniform3fv(U("uRight"), right); gl.uniform3fv(U("uUp"), up);
    gl.uniform1f(U("uTanF"), Math.tan((C.fov * Math.PI) / 360)); gl.uniform1f(U("uAsp"), w / Math.max(1, h));
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
  var queued = false, req = function () { if (!queued) { queued = true; requestAnimationFrame(function () { queued = false; draw(); }); } };
  var drag = null;
  cv.addEventListener("pointerdown", function (e) { drag = [e.clientX, e.clientY]; cv.setPointerCapture(e.pointerId); cv.style.cursor = "grabbing"; });
  cv.addEventListener("pointermove", function (e) { if (!drag) return;
    az -= (e.clientX - drag[0]) * 0.006; el = Math.max(-1.55, Math.min(1.55, el + (e.clientY - drag[1]) * 0.006));
    drag = [e.clientX, e.clientY]; req(); });
  var end = function () { drag = null; cv.style.cursor = "grab"; };
  cv.addEventListener("pointerup", end); cv.addEventListener("pointercancel", end);
  cv.addEventListener("wheel", function (e) { e.preventDefault(); r = Math.max(0.05 * M.half, Math.min(20 * M.half, r * Math.exp(e.deltaY * 0.001))); req(); }, {passive: false});
  window.addEventListener("resize", req);
  draw();
  } catch (e) {
    showErr("Could not render the 3D view: " + (e && e.message ? e.message : String(e)));
  }
})();
</script>
</body>
</html>
`;
}
