// GLSL3 ray marcher for the Phase-2b 3D viewer (design §5.5) and makeMaterial(THREE, opts).
// One fragment pass on the back faces of the L0 box (mesh local coordinates = disk-frame kpc). Each ray is cut at the
// faces of the ±100 and ±25 kpc boxes into ≤ 5 segments; each segment samples the finest RESIDENT level that
// contains it (gas and stars independently), with a step of that level's voxel / uSpv, so no sample straddles two
// levels. Exact samples decode the 8 neighbouring u8 texels to linear values and mix them trilinearly (texelFetch);
// the fast path decodes the hardware-interpolated q (a log-space blend, used only while moving).
// Integral mode: gas column (or n_H-weighted mean of T, Z) -> LUT; stars: Σ_b = Σ ℓ_b dt -> Lupton asinh composite;
// the two layers combine by a screen blend. Volume mode: front-to-back emission/absorption of the gas over uBg.
// vel3d (uVq > 0): the gas layer is a velocity view derived per sample and per frame from the packed vector cube (uVel*)
// and the camera ray; integral = the weight-weighted mean along the ray (σ_los: the weighted dispersion of dot(v, d)), volume =
// opacity from the weight (uW*) with the colour of the view.
// TF mode (uTFOn = 1, volume mode, scalar fields): THOR-style volume rendering (Byrohl & Nelson 2025, §3.5.3) with the
// 256×64 transfer-function texture uTF (tf.js) over the window uTFWin, optional 2D lookup by the gradient magnitude
// (uTF2D, normalised by uGradMax dex/voxel), headlight shading (uShade) and an emissivity weight from uW* (uTFW, uGamma,
// uWRef). With uTFOn = 0 the shader computes exactly what it did before.
/* tune2: uSub shifts the whole raster by a sub-pixel offset (clip units) so the progressive refine frames average
   several sample positions per pixel (anti-aliasing of sub-pixel structure) */
export const VERT = `out vec3 vPos; uniform vec2 uSub;
void main() { vPos = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); gl_Position.xy += uSub * gl_Position.w; }`;

export const FRAG = `precision highp float; precision highp int; precision highp sampler3D;
uniform sampler3D uGas0, uGas1, uGas2, uW0, uW1, uW2, uStar0, uStar1, uStar2;
uniform vec3 uHalf; uniform float uBoxHalf, uN;
uniform float uL1Half;
uniform vec3 uGasHave, uWHave, uStarHave;
uniform vec2 uGasRange, uWRange, uStarRange0, uStarRange1, uStarRange2;
uniform float uMask0;
uniform vec3 uCamDisk; uniform int uMode, uKind;
uniform vec2 uDepthBounds; uniform int uOrtho; uniform vec3 uCamDir;
uniform vec2 uWin; uniform sampler2D uLut; uniform float uOpacity, uSpv; uniform int uExact, uFrame;
uniform float uGasMix, uStarMix, uStarQ, uStarS0; uniform vec3 uStarBal, uBg;
uniform float uFadeDex, uStarKnee, uStarOcc;
uniform float uPxAng, uAccW, uStarSat, uLumaLift; uniform vec2 uLodC, uNear;
uniform float uVolK, uVolGain, uStarFloor, uGasW; uniform vec2 uOccRange; uniform int uCompMode;
uniform sampler3D uVel0, uVel1, uVel2; uniform vec3 uVelHave; uniform float uVelV; uniform int uVq; uniform vec2 uWWin;
uniform sampler2D uTF; uniform int uTFOn, uTF2D, uTFW; uniform vec2 uTFWin; uniform float uShade, uGradMax, uGamma, uWRef;
uniform sampler3D uMacro; uniform int uMacN;
in vec3 vPos; out vec4 fragColor;
const float LOG2_10 = 3.321928094887362, LOG10_CM_PER_KPC = 21.489350545189;

float dec(float q, vec2 r) { return q < 0.5 ? 0.0 : exp2(LOG2_10 * (r.x + (q - 1.0) * (r.y - r.x) / 254.0)); }
vec3 dec3(vec3 q, vec2 r) { return vec3(dec(q.r, r), dec(q.g, r), dec(q.b, r)); }
float hl(int l) { return l == 0 ? uHalf.x : l == 1 ? uHalf.y : uHalf.z; }
float hv(vec3 v, int l) { return l == 0 ? v.x : l == 1 ? v.y : v.z; }
float linf(vec3 p) { vec3 a = abs(p); return max(a.x, max(a.y, a.z)); }

/* exact: 8 texelFetch, decode, trilinear in linear space (clamp-to-edge indices, q = 0 -> 0) */
float exact1(sampler3D s, vec3 p, float h, vec2 r) {
  vec3 g = (p / (2.0 * h) + 0.5) * uN - 0.5, i0 = floor(g), f = g - i0; ivec3 b = ivec3(i0), hi = ivec3(int(uN) - 1); float v = 0.0;
  for (int c = 0; c < 8; c++) { ivec3 o = ivec3(c & 1, (c >> 1) & 1, (c >> 2) & 1); vec3 w = mix(1.0 - f, f, vec3(o));
    v += w.x * w.y * w.z * dec(floor(texelFetch(s, clamp(b + o, ivec3(0), hi), 0).r * 255.0 + 0.5), r); }
  return v; }
vec3 exact3(sampler3D s, vec3 p, float h, vec2 r) {
  vec3 g = (p / (2.0 * h) + 0.5) * uN - 0.5, i0 = floor(g), f = g - i0; ivec3 b = ivec3(i0), hi = ivec3(int(uN) - 1); vec3 v = vec3(0.0);
  for (int c = 0; c < 8; c++) { ivec3 o = ivec3(c & 1, (c >> 1) & 1, (c >> 2) & 1); vec3 w = mix(1.0 - f, f, vec3(o));
    v += w.x * w.y * w.z * dec3(floor(texelFetch(s, clamp(b + o, ivec3(0), hi), 0).rgb * 255.0 + 0.5), r); }
  return v; }
float fast1(sampler3D s, vec3 p, float h, vec2 r) { return dec(texture(s, p / (2.0 * h) + 0.5).r * 255.0, r); }
vec3 fast3(sampler3D s, vec3 p, float h, vec2 r) { return dec3(texture(s, p / (2.0 * h) + 0.5).rgb * 255.0, r); }

float gasAt(vec3 p, int l) {
  if (l == 0 && length(p) > uMask0) return 0.0;
  float h = hl(l);
  if (uExact == 1) return l == 0 ? exact1(uGas0, p, h, uGasRange) : l == 1 ? exact1(uGas1, p, h, uGasRange) : exact1(uGas2, p, h, uGasRange);
  return l == 0 ? fast1(uGas0, p, h, uGasRange) : l == 1 ? fast1(uGas1, p, h, uGasRange) : fast1(uGas2, p, h, uGasRange); }
float wAt(vec3 p, int l) {
  if (l == 0 && length(p) > uMask0) return 0.0;
  float h = hl(l);
  if (uExact == 1) return l == 0 ? exact1(uW0, p, h, uWRange) : l == 1 ? exact1(uW1, p, h, uWRange) : exact1(uW2, p, h, uWRange);
  return l == 0 ? fast1(uW0, p, h, uWRange) : l == 1 ? fast1(uW1, p, h, uWRange) : fast1(uW2, p, h, uWRange); }
vec3 starAt(vec3 p, int l) {
  if (l == 0 && length(p) > uMask0) return vec3(0.0);
  float h = hl(l);
  if (uExact == 1) return l == 0 ? exact3(uStar0, p, h, uStarRange0) : l == 1 ? exact3(uStar1, p, h, uStarRange1) : exact3(uStar2, p, h, uStarRange2);
  return l == 0 ? fast3(uStar0, p, h, uStarRange0) : l == 1 ? fast3(uStar1, p, h, uStarRange1) : fast3(uStar2, p, h, uStarRange2); }

/* finest resident level whose box contains p (strictly coarser than \`below\`), -1 if none */
int pick(vec3 have, vec3 p, int below) {
  float m = linf(p);
  for (int l = 2; l >= 0; l--) if (l < below && hv(have, l) > 0.0 && m < hl(l)) return l;
  return -1; }
/* tune2 footprint LOD: a level is used only while its voxel is at least c pixels wide at the segment's distance
   (fp = kpc per pixel there); between 0.5 c and c it is blended with the next coarser resident level. Columns are
   conserved on every level, so this changes only the resolution, and it removes the sub-pixel sparkle (aliasing) of
   the fine levels in wide views. Returns the level and, in mix, the weight of that level (1 = no blend). */
int lodLevel(vec3 have, vec3 p, int l, float fp, float c, out int coarse, out float mixw) {
  coarse = -1; mixw = 1.0;
  if (l < 0 || c <= 0.0) return l;
  for (int i = 0; i < 3; i++) {
    int lc = pick(have, p, l);
    if (lc < 0) return l;                                     /* nothing coarser resident: keep l */
    float r = 2.0 * hl(l) / uN / (c * fp);
    if (r >= 1.0) return l;                                   /* wide enough on screen */
    if (r >= 0.5) { coarse = lc; mixw = smoothstep(0.5, 1.0, r); return l; }
    l = lc; }
  return l; }
/* fade-in: a level whose fade < 1 is mixed linearly with the next coarser resident level */
float gasVal(vec3 p, int l) { float v = gasAt(p, l), f = hv(uGasHave, l);
  if (f < 0.999) { int c = pick(uGasHave, p, l); v = mix(c >= 0 ? gasAt(p, c) : 0.0, v, f); } return v; }
float wVal(vec3 p, int l) { float v = wAt(p, l), f = hv(uWHave, l);
  if (f < 0.999) { int c = pick(uWHave, p, l); v = mix(c >= 0 ? wAt(p, c) : 0.0, v, f); } return v; }
vec3 starVal(vec3 p, int l) { vec3 v = starAt(p, l); float f = hv(uStarHave, l);
  if (f < 0.999) { int c = pick(uStarHave, p, l); v = mix(c >= 0 ? starAt(p, c) : vec3(0.0), v, f); } return v; }

/* vel3d: the packed velocity cube (vizdata.packVelocity): R, G, B = linear q of vx, vy, vz on ±uVelV, A = 1 where
   non-empty, empty voxels packed as q 128 (0 km/s). The trilinear blend of q decodes (affine) to Σ wᵢ vᵢ over the
   non-empty corners and the blended A is Σ wᵢ, so velAt returns the premultiplied pair (Σ wᵢ vᵢ, Σ wᵢ): LOD and fade
   mixes stay linear, and v = xyz / w is the mean over the non-empty corners. */
vec4 velRaw(sampler3D s, vec3 p, float h) {
  if (uExact == 1) {
    vec3 g = (p / (2.0 * h) + 0.5) * uN - 0.5, i0 = floor(g), f = g - i0; ivec3 b = ivec3(i0), hi = ivec3(int(uN) - 1); vec4 v = vec4(0.0);
    for (int c = 0; c < 8; c++) { ivec3 o = ivec3(c & 1, (c >> 1) & 1, (c >> 2) & 1); vec3 w = mix(1.0 - f, f, vec3(o));
      vec4 t = texelFetch(s, clamp(b + o, ivec3(0), hi), 0); v += w.x * w.y * w.z * vec4(floor(t.rgb * 255.0 + 0.5), t.a); }
    return v; }
  vec4 t = texture(s, p / (2.0 * h) + 0.5); return vec4(t.rgb * 255.0, t.a); }
vec4 velAt(vec3 p, int l) {
  if (l == 0 && length(p) > uMask0) return vec4(0.0);
  float h = hl(l); vec4 r = l == 0 ? velRaw(uVel0, p, h) : l == 1 ? velRaw(uVel1, p, h) : velRaw(uVel2, p, h);
  return vec4(-uVelV + (r.rgb - 1.0) * (2.0 * uVelV / 254.0), r.a); }
vec4 velVal(vec3 p, int l) { vec4 v = velAt(p, l); float f = hv(uVelHave, l);
  if (f < 0.999) { int c = pick(uVelHave, p, l); v = mix(c >= 0 ? velAt(p, c) : vec4(0.0), v, f); } return v; }
/* the view of one sample (uVq 1 v_los, 2 v_r, 3 v_phi, 4 |v|, 5 σ_los: dot(v, d) here, its moment 2 along the ray at the end).
   Disk frame: ẑ = Lhat, d = the camera ray direction, so v_los > 0 moves away from the camera (redshift) */
float velQ(vec3 v, vec3 p, vec3 d) {
  if (uVq == 1 || uVq == 5) return dot(v, d);
  if (uVq == 2) { float r = length(p); return r > 1e-6 * max(uHalf.x, 0.0) ? dot(v, p) / r : 0.0; }
  if (uVq == 3) { vec2 t = vec2(-p.y, p.x); float r = length(t); return r > 1e-6 * max(uHalf.x, 0.0) ? dot(v.xy, t) / r : 0.0; }
  return length(v); }

/* TF mode (THOR §3.5.3): gradient of the colour field's log value by central differences on level l, in dex per L1 voxel
   (0.78 kpc; disk-frame axes): the difference over one voxel of level l is scaled by uL1Half/hl(l) (never hl(1)/hl(l),
   because lodWindow() slides uHalf.y to L2/L3 on zoom-in), so the 2D TF rows and the shading classify the same gas alike
   on every level (no jump at the ±25/±100 kpc faces or on a LOD switch) and match the editor's 2D histogram, which is
   built on L1. It reads the hardware-interpolated q (6 fetches, LOD/fade/mask not applied): q is linear in log v,
   so the q difference is the log difference. Empty texels (q 0) blend in as low values, so the edge of the deposited
   gas reads as a steep gradient (a real boundary). */
float qAt(vec3 t, int l) { return (l == 0 ? texture(uGas0, t).r : l == 1 ? texture(uGas1, t).r : texture(uGas2, t).r) * 255.0; }
vec3 gradAt(vec3 p, int l) {
  vec3 t = p / (2.0 * hl(l)) + 0.5; float e = 1.0 / uN, s = 0.5 * (uGasRange.y - uGasRange.x) / 254.0;
  s *= uL1Half / hl(l);
  return s * vec3(qAt(t + vec3(e, 0.0, 0.0), l) - qAt(t - vec3(e, 0.0, 0.0), l), qAt(t + vec3(0.0, e, 0.0), l) - qAt(t - vec3(0.0, e, 0.0), l),
                  qAt(t + vec3(0.0, 0.0, e), l) - qAt(t - vec3(0.0, 0.0, e), l)); }
/* TF lookup at normalised value x and gradient magnitude gn (row 0 when the TF is 1D: all rows are equal) */
vec4 tfAt(float x, float gn) { return texture(uTF, vec2((clamp(x, 0.0, 1.0) * 255.0 + 0.5) / 256.0, (clamp(gn, 0.0, 1.0) * 63.0 + 0.5) / 64.0)); }
/* headlight shading: two-sided Lambert + a soft Blinn-Phong lobe (light = view = −d, so H = −d), normal = the gradient;
   ambient 0.35 keeps the far sides readable. Fades in with the gradient (no normal in flat regions). */
vec3 shadeTF(vec3 c, vec3 g, float gn, vec3 d) {
  float gl = length(g); if (gl <= 1e-6 || uShade <= 0.0) return c;
  float nd = abs(dot(g / gl, d));
  vec3 lit = c * (0.35 + 0.65 * nd) + vec3(0.25 * pow(nd, 24.0));
  return mix(c, lit, uShade * smoothstep(0.02, 0.1, gn)); }

vec2 slab(vec3 o, vec3 d, float h) { vec3 inv = 1.0 / d, a = (vec3(-h) - o) * inv, b = (vec3(h) - o) * inv;
  vec3 lo = min(a, b), hi = max(a, b); return vec2(max(max(lo.x, lo.y), lo.z), min(min(hi.x, hi.y), hi.z)); }
/* t range of the r = uMask0 sphere along o + t d (x > y when missed). Outside the L1 box (segments 0 and 4) every layer
   samples L0, which is zero beyond uMask0, so samples outside this range add exactly nothing */
vec2 maskT(vec3 o, vec3 d) { float b = dot(o, d), q = b * b - dot(o, o) + uMask0 * uMask0;
  return q > 0.0 ? vec2(-b - sqrt(q), -b + sqrt(q)) : vec2(1e30, -1e30); }
/* empty-space skipping: uMacro holds, per 8³-texel macrocell of window slot l (z offset l * uMacN), R = the max gas code and
   G = 255 where any star texel (colour or dust) is set, both dilated by one cell to cover the trilinear corners (macroMax).
   Returns the ray's exit t from the macrocell around p when nothing there can contribute (the gas max, rounded up one
   code, decodes below lfloor and there is no starlight), else -1 */
float macroExit(vec3 o, vec3 d, vec3 p, int l, bool gasOff, bool starsOn, float lfloor) {
  float h = hl(l), cw = max(16.0 * h / max(uN, 1.0), 1e-9); vec3 c = clamp(floor((p + h) / cw), 0.0, float(uMacN - 1)), lo = c * cw - h, hi = lo + cw;
  vec2 m = texelFetch(uMacro, ivec3(c) + ivec3(0, 0, l * uMacN), 0).rg * 255.0;
  bool gasEmpty = gasOff || m.r < 0.5 || uGasRange.x + m.r * (uGasRange.y - uGasRange.x) / 254.0 < lfloor - 1e-4;
  bool starEmpty = !starsOn || m.g < 0.5;
  if (!gasEmpty || !starEmpty) return -1.0;
  vec3 a = (lo - o) / d, b = (hi - o) / d;
  return min(min(max(a.x, b.x), max(a.y, b.y)), max(a.z, b.z)); }
float hash(vec2 p, float f) { p = fract(p * vec2(0.1031, 0.1030) + f * 0.61803399); p += dot(p, p.yx + 33.33); return fract((p.x + p.y) * p.x); }
vec3 lutc(float x) { return texture(uLut, vec2((clamp(x, 0.0, 1.0) * 255.0 + 0.5) / 256.0, 0.5)).rgb; }
float asinhf(float x) { float ax = abs(x), s = x < 0.0 ? -1.0 : 1.0; if (ax > 1e10) return s * (log(ax) + 0.69314718); return s * log(ax + sqrt(ax * ax + 1.0)); }
vec3 lupton(vec3 S) {        /* S = (Σ_i, Σ_r, Σ_g) [L_AB0 kpc^-2] -> sRGB (design §4.5) */
  if (!(uStarS0 > 0.0)) return vec3(0.0);
  vec3 c = uStarBal * S / uStarS0; float I = (c.r + c.g + c.b) / 3.0;
  if (!(I > 0.0)) return vec3(0.0);
  float qI = uStarQ * I;
  c *= abs(qI) > 1e-6 ? asinhf(qI) / qI : 1.0;
  /* tune2: a mild saturation boost about the channel mean (uStarSat = 1 is plain Lupton) */
  float mc = (c.r + c.g + c.b) / 3.0; c = max(vec3(0.0), mc + (c - mc) * uStarSat);
  float m = max(c.r, max(c.g, c.b));
  /* tune1: a soft shoulder on the max channel instead of the hard m > 1 clip, so the bulge keeps its gradient; the
     scale is common to the 3 channels (hue kept). uStarKnee = 0 restores the plain Lupton clip. */
  if (uStarKnee > 0.0 && m > uStarKnee) { float k = uStarKnee, r = 1.0 - k; c *= (k + r * (1.0 - exp(-(m - k) / r))) / m; }
  else if (m > 1.0) c /= m;
  return c; }

void main() {
  vec3 o = uCamDisk, dv = vPos - uCamDisk;
  float dlen = length(dv);
  if (uOrtho != 1 && dlen < 1e-6) { fragColor = vec4(uBg, uAccW); return; }
  float dirLen = length(uCamDir);
  if (uOrtho == 1 ? !(dirLen >= 1e-6) : !(dlen >= 1e-6)) { fragColor = vec4(uBg, uAccW); return; }
  vec3 d = uOrtho == 1 ? uCamDir / max(dirLen, 1e-6) : dv / max(dlen, 1e-6);
  if (uOrtho == 1) { o = vPos - d * (4.0 * uBoxHalf); }
  d = mix(d, mix(vec3(-1e-7), vec3(1e-7), step(vec3(0.0), d)), vec3(lessThan(abs(d), vec3(1e-7))));
  vec2 tb = slab(o, d, uHalf.x); float t0 = max(tb.x, 0.0), t1 = tb.y;
  if (!(uHalf.x > 0.0) || !(t1 > t0)) { fragColor = vec4(uBg, uAccW); return; }
  float db0 = uDepthBounds.x >= 0.0 ? min(uDepthBounds.x, 1.0) : 0.0;
  float db1 = uDepthBounds.y >= db0 ? min(uDepthBounds.y, 1.0) : (uDepthBounds.y < db0 ? db0 : 1.0);
  float ct0 = mix(t0, t1, db0), ct1 = mix(t0, t1, db1);
  t0 = ct0; t1 = ct1;
  if (!(t1 > t0 + 1e-6 * uHalf.x)) { fragColor = vec4(uBg, uAccW); return; }
  /* vel3d: in a velocity view (uVq > 0) the gas layer is the velocity cube with its weight (uW*: n_H or an ion); a level
     is usable where both are resident */
  bool velMode = uVq > 0;
  vec3 gHave = velMode ? min(uVelHave, uWHave) : uGasHave;
  bool gasOn = uGasMix > 0.0 && (gHave.x + gHave.y + gHave.z) > 0.0, starOn = uStarMix > 0.0 && (uStarHave.x + uStarHave.y + uStarHave.z) > 0.0;
  bool weighted = !velMode && uKind == 1 && uMode == 0;
  float num2 = 0.0, wspan = max(uWWin.y - uWWin.x, 1e-6);
  /* TF mode: volume mode of a scalar gas field with the transfer function uTF instead of the fixed ramp; tfW: the
     emissivity weight (uW*, e.g. n_H) scales the emitted colour by (w / 10^uWRef)^uGamma */
  bool tfMode = uTFOn == 1 && uMode == 1 && !velMode, tfW = tfMode && uTFW == 1 && uGamma > 0.0;
  float tspan = max(uTFWin.y - uTFWin.x, 1e-6), gdiv = 1.0 / max(uGradMax, 1e-6);
  /* segment breakpoints: entry/exit of the ±100 and ±25 boxes (nested, so already ordered) */
  vec2 s1 = slab(o, d, uHalf.y), s2 = slab(o, d, uHalf.z);
  if (s1.x >= s1.y) s1 = vec2(t1); if (s2.x >= s2.y) s2 = vec2(clamp(s1.x, t0, t1));
  float bp[6]; bp[0] = t0; bp[1] = clamp(s1.x, t0, t1); bp[2] = clamp(s2.x, bp[1], t1); bp[3] = clamp(s2.y, bp[2], t1); bp[4] = clamp(s1.y, bp[3], t1); bp[5] = t1;
  /* tune2: interleaved-gradient ray jitter (decorrelated per refine frame, averaged by the accumulation) */
  float jit = fract(52.9829189 * fract(dot(gl_FragCoord.xy + 5.588238 * float(uFrame & 63), vec2(0.06711056, 0.00583715)))), sumG = 0.0, num = 0.0, den = 0.0; vec3 sumS = vec3(0.0), C = vec3(0.0); float A = 0.0;
  /* tune3: kappa = uVolK * opacity² per kpc (was 0.25 * opacity²), so the disk and the inner CGM reach mid-to-high LUT
     brightness at the default opacity; uVolGain scales the emitted colour */
  float span = max(uWin.y - uWin.x, 1e-6), kappa = uVolK * uOpacity * uOpacity;
  if (!(uVolK > 0.0 && uOpacity > 0.0)) kappa = 0.0;
  int it = 0; vec2 mk = maskT(o, d);
  for (int s = 0; s < 5; s++) {
    float ta = bp[s], tl = bp[s + 1] - ta; if (!(tl > 1e-7 * uHalf.x)) continue;
    vec3 pm = o + d * (ta + 0.5 * tl);
    int lg = gasOn ? pick(gHave, pm, 3) : -1, lw = (weighted || tfW) ? pick(uWHave, pm, 3) : -1, ls = starOn ? pick(uStarHave, pm, 3) : -1;
    float fp = uPxAng * max(length(pm - o), 1.0), mg = 1.0, mw = 1.0, ms = 1.0; int cg = -1, cw = -1, cs = -1;
    if (uOrtho == 1) fp = uPxAng;
    lg = lodLevel(gHave, pm, lg, fp, uLodC.x, cg, mg); lw = lodLevel(uWHave, pm, lw, fp, uLodC.x, cw, mw);
    ls = lodLevel(uStarHave, pm, ls, fp, uLodC.y, cs, ms);
    bool doGas = lg >= 0 && !(uMode == 1 && A > 0.99);
    if (!doGas && ls < 0) continue;
    float dv = 1e9; if (lg >= 0) dv = min(dv, hl(lg)); if (ls >= 0) dv = min(dv, hl(ls));
    float nSafe = uN >= 1.0 ? uN : 1.0, spvSafe = uSpv > 1e-4 ? uSpv : 1e-4;
    float dt = 2.0 * (dv > 1e-9 ? dv : 1e-9) / nSafe / spvSafe;
    if (!(dt > tl / 4096.0)) dt = tl / 4096.0;
    int n = clamp(int(ceil(min(tl / dt, 4096.0))), 1, 4096); float h = tl / float(n);
    /* L0-only segments march only the samples inside the mask sphere. Empty-space skipping (volume mode, scalar gas): the
       segment reads one level per layer (no LOD blend, no fade), so samples in macrocells that cannot contribute are stepped
       over on the same sample grid; both leave the image unchanged */
    int k0 = 0;
    if (s == 0 || s == 4) { if (!(mk.y > ta && mk.x < ta + tl)) continue;
      k0 = max(0, int(clamp(floor((mk.x - ta) / h - jit), 0.0, float(n)))); n = min(n, int(clamp(ceil((mk.y - ta) / h - jit) + 1.0, 0.0, float(n)))); }
    int lm = lg >= 0 ? lg : ls; float lfloor = tfMode ? uTFWin.x : uWin.x;
    /* macroExit decodes the max code as the highest value, so bound gas needs an increasing code-to-value map */
    bool skipOk = uMacN > 0 && uMode == 1 && !velMode && lm >= 0 && cg < 0 && cs < 0
      && (lg < 0 || (hv(gHave, lg) >= 0.999 && uGasRange.y > uGasRange.x))
      && (ls < 0 || (ls == lm && hv(uStarHave, ls) >= 0.999));
    for (int k = k0; k < 4096; k++) {
      if (k >= n || it >= 4096 || (uMode == 1 && A > 0.99 && ls < 0)) break; it++;
      float tk = ta + (float(k) + jit) * h; vec3 p = o + d * tk;
      if (skipOk) { float te = macroExit(o, d, p, lm, lg < 0 || A > 0.99, ls >= 0, lfloor);
        if (te > tk) { k = max(k, int(clamp(floor((te - ta) / h - jit), 0.0, float(n)))); continue; } }
      /* tune2 near fade: material closer to the camera than uNear.x is left out, fading in by uNear.y, so cells right in
         front of the lens no longer swell into out-of-focus discs when the camera is inside the halo */
      float nearF = uNear.y > uNear.x ? smoothstep(uNear.x, uNear.y, tk) : 1.0;
      float hw = h * nearF; if (!(hw > 0.0)) continue;
      if (velMode && lg >= 0 && !(uMode == 1 && A > 0.99)) {
        /* vel3d: weight w (density) and the premultiplied velocity at p, mixed with the coarser level like the gas */
        float w = wVal(p, lg); vec4 m = velVal(p, lg); if (cg >= 0) { w = mix(wVal(p, cg), w, mg); m = mix(velVal(p, cg), m, mg); }
        if (w > 0.0 && m.w > 1e-3) {
          float qv = velQ(m.xyz / m.w, p, d);
          if (uMode == 0) { float ww = w * hw; num += ww * qv; num2 += ww * qv * qv; den += ww; }
          else { float xw = clamp((log2(w) / LOG2_10 - uWWin.x) / wspan, 0.0, 1.0);   /* opacity from the weight's volume window */
            if (xw > 0.0) { float a = 1.0 - exp(-kappa * xw * xw * hw); C += (1.0 - A) * a * lutc((qv - uWin.x) / span); A += (1.0 - A) * a; } }
        }
      } else if (lg >= 0 && !(uMode == 1 && A > 0.99)) {
        float v = gasVal(p, lg); if (cg >= 0) v = mix(gasVal(p, cg), v, mg);
        if (uMode == 0) {
          if (weighted) { float w = lw >= 0 ? wVal(p, lw) : 0.0; if (lw >= 0 && cw >= 0) w = mix(wVal(p, cw), w, mw); num += w * v * hw; den += w * hw; }
          else sumG += v * hw;
        } else if (tfMode) {
          /* THOR: C = ∫ c μ exp(−∫ μ) ds, front to back. Per step μ = kappa alpha_TF (kappa = uVolK opacity² per kpc,
             as the ramp's kappa x²), opacity a = 1 − exp(−μ h) (= μ h for thin steps), emission (1 − A) a c W with W the
             emissivity weight; values below the TF window are transparent, above it take the TF's top texel */
          float x = v > 0.0 ? (log2(v) / LOG2_10 - uTFWin.x) / tspan : -1.0;
          if (x >= 0.0) {
            vec3 g = vec3(0.0); float gn = 0.0;
            if (uTF2D == 1) { g = gradAt(p, lg); if (cg >= 0 && mg < 1.0) g = mix(gradAt(p, cg), g, mg); gn = length(g) * gdiv; }
            vec4 tf = tfAt(x, gn);
            if (tf.a > 0.0) {
              if (uShade > 0.0 && uTF2D != 1) { g = gradAt(p, lg); if (cg >= 0 && mg < 1.0) g = mix(gradAt(p, cg), g, mg); gn = length(g) * gdiv; }
              float a = 1.0 - exp(-kappa * tf.a * hw), W = 1.0;
              if (tfW && lw >= 0) { float w = wVal(p, lw); if (cw >= 0) w = mix(wVal(p, cw), w, mw);
                W = w > 0.0 ? exp2(clamp(uGamma * (log2(w) - LOG2_10 * uWRef), -40.0, 40.0)) : 0.0; }
              C += (1.0 - A) * a * W * shadeTF(tf.rgb, g, gn, d); A += (1.0 - A) * a; }
          }
        } else if (v > 0.0) {
          float x = clamp((log2(v) / LOG2_10 - uWin.x) / span, 0.0, 1.0);
          if (x > 0.0) { float a = 1.0 - exp(-kappa * x * x * hw); C += (1.0 - A) * a * lutc(x); A += (1.0 - A) * a; }
        }
      }
      if (ls >= 0) { vec3 sv = starVal(p, ls); if (cs >= 0) sv = mix(starVal(p, cs), sv, ms); sumS += sv * hw; }
    }
  }
  vec3 gas = vec3(0.0);
  if (gasOn) {
    if (uMode == 1) {
      /* emissive TF (density-weighted): soft knee instead of clipping, hue kept: linear up to 0.6 in the brightest
         channel, then 0.6 + 0.4 (1 − exp(−(m − 0.6) / 0.4)), so dense clouds and the disk stay coloured, not white */
      vec3 e = min(C * uVolGain, vec3(1e30));
      e = max(e, vec3(0.0)); float m = max(e.r, max(e.g, e.b));
      if (tfW && m > 0.6) e *= (0.6 + 0.4 * (1.0 - exp(-(m - 0.6) / 0.4))) / m;
      gas = min(e, vec3(1.0)) + (1.0 - A) * uBg; }
    else if (velMode) {
      /* vel3d integral: the weight-weighted mean of the view along the ray (moment 1), or for σ_los the weighted dispersion
         of dot(v, d), sqrt(moment 2 − moment 1²); it fades into the background below the weight column floor uWWin.x */
      float m1 = den > 0.0 ? num / den : 0.0, qv = uVq == 5 ? (den > 0.0 ? sqrt(max(num2 / den - m1 * m1, 0.0)) : 0.0) : m1;
      float lc = den > 0.0 ? log2(den) / LOG2_10 + LOG10_CM_PER_KPC : -1e30;
      gas = mix(uBg, lutc((qv - uWin.x) / span), smoothstep(uWWin.x - max(uFadeDex, 1e-3), uWWin.x, lc));
    } else {
      float lv = weighted ? (den > 0.0 && num > 0.0 ? log2(num / den) / LOG2_10 : -1e30) : (sumG > 0.0 ? log2(sumG) / LOG2_10 + LOG10_CM_PER_KPC : -1e30);
      float x = (lv - uWin.x) / span;
      /* tune1: columns below the window fade from LUT(0) into the background over uFadeDex dex (soft floor), so
         empty / masked regions (Σ = 0) leave no silhouette and sparse regions have no hard staircase edge */
      gas = mix(uBg, lutc(x), smoothstep(-max(uFadeDex, 1e-3) / span, 0.0, x));
    }
    /* tune1: a vignette at the limb of the r = uMask0 sphere (rays whose closest approach to the centre is within the
       outer 25 %; tune2: was 15 %), so wide views show no hard disc edge where the L0 mask cuts the CGM; columns are not changed */
    if (gHave.x > 0.0 && uMask0 > 0.0) { float bimp = length(cross(o, d)); gas = mix(uBg, gas, 1.0 - smoothstep(0.75 * uMask0, uMask0, bimp)); }
  } else gas = uBg;                  /* gas layer off or not resident yet: stars over the background */
  vec3 star = starOn ? uStarMix * lupton(sumS) : vec3(0.0);
  /* tune3: the faint stellar envelope fades out below a floor of its max channel (uStarFloor .. 3 uStarFloor), so it no
     longer tints the gas around the disk khaki; bright starlight is unchanged */
  if (starOn && uStarFloor > 0.0) { float s0 = max(star.r, max(star.g, star.b)); star *= smoothstep(uStarFloor, 3.0 * uStarFloor, s0); }
  float gm = gasOn ? uGasMix : 1.0;
  /* tune1: the layers screen-blend; then, where the starlight is bright (smoothstep 0.04…0.45 of its max channel,
     times uStarOcc), the result takes the stars' hue at max(star, 0.7 × blend) brightness. A bright gas disk therefore
     no longer bleaches the stellar colours (yellow bulge, blue arms), and no dark rim appears. uStarOcc = 0: plain screen */
  /* tune2: the gas layer is mixed toward the background (was: scaled toward black), so an empty column inside the
     box is exactly uBg and the box silhouette no longer shows as a darker hexagon */
  float sm = max(star.r, max(star.g, star.b)), occ = uStarOcc * smoothstep(uOccRange.x, uOccRange.y, sm);
  bool lightBg = dot(uBg, vec3(0.299, 0.587, 0.114)) > 0.5;
  if (uCompMode == 1) {
    /* tune3 composite: bright starlight attenuates the gas layer toward the background (occ), then the stars screen over
       it. No hue replacement, so the faint stellar envelope adds light over the gas instead of tinting it olive, and the
       bright disk keeps the stellar colours because the gas under it is dimmed rather than bleached into white */
    /* fix-ui V1: uGasW (< 1 in close views, from the viewer) lowers the gas layer under the stars, so a near-white gas
       disk at the top of the LUT leaves the screen blend room for the stellar colours */
    vec3 g = mix(uBg, gas, gm * (starOn ? uGasW : 1.0) * (1.0 - occ));
    fragColor = vec4(lightBg ? mix(g, star, clamp(sm, 0.0, 1.0)) : (1.0 - (1.0 - g) * (1.0 - star)), uAccW);
    /* #1436: occlusion changes the hue under the stars, never the brightness. The occluded composite is scaled up to the
       Rec. 601 luma of the plain screen of the un-occluded gas layer (recovered from g: occ only scales g - uBg), which is
       monotonic in the starlight, so the isophote where occ ramps up no longer shows as a dark shell around every
       stellar body. Off by default (uLumaLift 0, the v0.8.2 look: dust and starlight dim the gas under the stars). Dark backgrounds (screen blend) only; capped so no channel exceeds 1 (hue kept) */
    if (uLumaLift > 0.5 && starOn && dot(uBg, vec3(0.299, 0.587, 0.114)) <= 0.5) {
      vec3 c0 = 1.0 - (1.0 - (uBg + (g - uBg) / max(1.0 - occ, 1e-3))) * (1.0 - star);
      float l = dot(fragColor.rgb, vec3(0.299, 0.587, 0.114)), l0 = dot(c0, vec3(0.299, 0.587, 0.114));
      if (l0 > l && l > 1e-6) fragColor.rgb *= min(l0 / l, 1.0 / max(fragColor.r, max(fragColor.g, fragColor.b))); }
  } else {
    vec3 g0 = mix(uBg, gas, gm);
    vec3 base = lightBg ? mix(g0, star, clamp(sm, 0.0, 1.0)) : (1.0 - (1.0 - g0) * (1.0 - star));
    vec3 tint = star / max(sm, 1e-4) * max(sm, 0.7 * max(base.r, max(base.g, base.b)));
    /* tune2: alpha = uAccW, the running-mean weight of this refine frame (1 for a single frame) */
    fragColor = vec4(mix(base, tint, occ), uAccW);
  }
}`;

/* Macrocell maxima of one cube (n³ texels of c = 1 or 4 bytes, x fastest) for macroExit: per B³ block the max code (c = 1)
   or 255 where any star texel has colour or real dust (c = 4: rgb > 0 or 0 < a < 255; a = 255 is the no-dust sentinel,
   handled in the shader), then dilated by one block, since a sample's trilinear corners reach one texel past its block */
export function macroMax(d, n, c = 1, B = 8) {
  if (!Number.isInteger(B) || B < 1 || B > 0x40000000 || (B & (B - 1)) !== 0) {
    throw new Error("macroMax: B must be a power of two");
  }
  const nNum = typeof n === "boolean" ? NaN : Number(n);
  if (!Number.isFinite(nNum) || nNum <= 0) return new Uint8Array(0);
  const ni = Math.floor(nNum);
  if (ni <= 0) return new Uint8Array(0);
  const sh = 31 - Math.clz32(B), M = Math.ceil(ni / B), totalM = M * M * M;
  if (!Number.isSafeInteger(totalM) || totalM > 0x7fffffff) {
    throw new RangeError("macroMax: n is too large");
  }
  const raw = new Uint8Array(totalM), out = new Uint8Array(totalM);
  if (!d || typeof d.length !== "number") { out.fill(255); return out; }
  const len = d.length;
  for (let z = 0, i = 0; z < ni; z++) for (let y = 0; y < ni; y++) {
    const row = ((z >> sh) * M + (y >> sh)) * M;
    if (c === 1) for (let x = 0; x < ni; x++, i++) {
      const k = row + (x >> sh);
      if (i >= len) { raw[k] = 255; continue; }
      const rv = d[i];
      if (!Number.isFinite(rv)) { raw[k] = 255; continue; }
      const v = rv > 0 ? (rv >= 255 ? 255 : Math.ceil(rv)) : 0;
      if (v > raw[k]) raw[k] = v;
    } else for (let x = 0; x < ni; x++, i += 4) {
      const k = row + (x >> sh);
      if (i + 3 >= len) { raw[k] = 255; continue; }
      const r0 = d[i], r1 = d[i + 1], r2 = d[i + 2], r3 = d[i + 3];
      if (!Number.isFinite(r0) || !Number.isFinite(r1) || !Number.isFinite(r2) || !Number.isFinite(r3)
        || r0 > 0 || r1 > 0 || r2 > 0 || (r3 > 0 && r3 < 255)) {
        raw[k] = 255;
      }
    }
  }
  for (let z = 0; z < M; z++) for (let y = 0; y < M; y++) for (let x = 0; x < M; x++) {
    let m = 0;
    for (let zz = Math.max(0, z - 1); zz <= Math.min(M - 1, z + 1); zz++) for (let yy = Math.max(0, y - 1); yy <= Math.min(M - 1, y + 1); yy++)
      for (let xx = Math.max(0, x - 1); xx <= Math.min(M - 1, x + 1); xx++) { const v = raw[(zz * M + yy) * M + xx]; if (v > m) m = v; }
    out[(z * M + y) * M + x] = m;
  }
  return out;
}
/* RG bytes of the uMacro texture (M × M × 3M, slot l at z offset l M) from the macroMax arrays of the 3 gas and star slots;
   a missing array means "unknown" and is filled with 255, so nothing is skipped there */
export function packMacro(gas, stars, M) {
  const mNum = typeof M === "boolean" ? NaN : Number(M);
  if (!Number.isFinite(mNum) || mNum <= 0) return new Uint8Array(0);
  const mInt = Math.floor(mNum);
  if (mInt <= 0) return new Uint8Array(0);
  const S = mInt * mInt * mInt;
  if (!Number.isSafeInteger(S) || 6 * S > 0x7fffffff) {
    throw new RangeError("packMacro: M is too large");
  }
  const out = new Uint8Array(2 * 3 * S);
  const readByte = (arr, i) => {
    if (!arr || typeof arr.length !== "number" || i >= arr.length) return 255;
    const v = Number(arr[i]);
    if (!Number.isFinite(v)) return 255;
    return v <= 0 ? 0 : (v >= 255 ? 255 : v);
  };
  for (let l = 0; l < 3; l++) {
    const gArr = gas ? gas[l] : null;
    const sArr = stars ? stars[l] : null;
    for (let i = 0; i < S; i++) {
      out[2 * (l * S + i)] = readByte(gArr, i);
      out[2 * (l * S + i) + 1] = readByte(sArr, i);
    }
  }
  return out;
}

/* Levels bound to the three shader slots (uHalf.x > uHalf.y > uHalf.z, nested boxes) at sliding-window index winIdx
   (0..2), prefix "L" (gas) or "S" (stars). Volume mode slides all three. A column (integral or emission mode) is a sum
   along the whole ray, so slot 0 stays L0/S0 (with the r_mask sphere) and only the two inner slots slide: the column
   of a pixel then does not change with zoom, and the finest levels still sharpen the view. */
export function lodWindow(winIdx, column, prefix = "L") {
  const p = prefix == null ? "L" : String(prefix);
  const raw = typeof winIdx === "boolean" ? NaN : Number(winIdx);
  const idx = Number.isFinite(raw) ? Math.max(0, Math.min(2, Math.floor(raw))) : 0;
  const all = [0, 1, 2, 3, 4].map(i => p + i);
  return column && idx > 0 ? [all[0], ...all.slice(idx + 1, idx + 3)] : all.slice(idx, idx + 3);
}

/* Shader patch chain in which every target must exist: a replace that silently matches nothing would drop a
   declaration and blank the 3D view. strictPatch(src).replace(a, b)...src */
export function strictPatch(src) {
  if (typeof src !== "string") throw new TypeError("strictPatch: src must be a string");
  return {src, replace(a, b) {
    if (typeof a !== "string" || a.length === 0 || !src.includes(a)) {
      throw new Error(`raymarch.js patch target missing: ${String(a).slice(0, 80)}`);
    }
    return strictPatch(src.replace(a, b)); }};
}

/* opts: {n} (cube size, default 256). Every sampler starts bound to an empty 1³ texture; the viewer binds levels. */
export function makeMaterial(T, opts = {}) {
  if (!T || typeof T !== "object") throw new TypeError("makeMaterial: THREE namespace is required");
  const safeOpts = opts && typeof opts === "object" ? opts : {};
  const rawN = typeof safeOpts.n === "boolean" ? NaN : Number(safeOpts.n);
  const e1 = new T.Data3DTexture(new Uint8Array(1), 1, 1, 1); e1.format = T.RedFormat; e1.needsUpdate = true;
  const e4 = new T.Data3DTexture(new Uint8Array(4), 1, 1, 1); e4.format = T.RGBAFormat; e4.needsUpdate = true;
  const lutTex = new T.DataTexture(new Uint8Array(256 * 4), 256, 1, T.RGBAFormat, T.UnsignedByteType);
  lutTex.minFilter = lutTex.magFilter = T.LinearFilter; lutTex.needsUpdate = true;
  /* TF texture: 256 (value) × 64 (gradient) RGBA8, tf.js buildTF bytes; write tfTex.image.data and set needsUpdate */
  const tfTex = new T.DataTexture(new Uint8Array(256 * 64 * 4), 256, 64, T.RGBAFormat, T.UnsignedByteType);
  tfTex.minFilter = tfTex.magFilter = T.LinearFilter; tfTex.needsUpdate = true;
  const u = v => ({value: v}), V2 = (a, b) => new T.Vector2(a, b), V3 = (a, b, c) => new T.Vector3(a, b, c);
  const uniforms = {
    uGas0: u(e1), uGas1: u(e1), uGas2: u(e1), uW0: u(e1), uW1: u(e1), uW2: u(e1), uStar0: u(e4), uStar1: u(e4), uStar2: u(e4),
    uHalf: u(V3(400, 100, 25)), uBoxHalf: u(400), uL1Half: u(100), uN: u(Number.isFinite(rawN) && rawN >= 1 ? rawN : 256),
    uGasHave: u(V3(0, 0, 0)), uWHave: u(V3(0, 0, 0)), uStarHave: u(V3(0, 0, 0)),
    uGasRange: u(V2(0, 1)), uWRange: u(V2(0, 1)), uStarRange0: u(V2(0, 1)), uStarRange1: u(V2(0, 1)), uStarRange2: u(V2(0, 1)),
    uMask0: u(400), uRedshift: u(0.0), uCamDisk: u(V3(0, 0, 1000)), uDepthBounds: u(V2(0, 1)), uOrtho: u(0), uCamDir: u(V3(0, 0, -1)), uMode: u(0), uKind: u(0), uWin: u(V2(0, 1)), uLut: u(lutTex),
    uOpacity: u(0.5), uSpv: u(1.0), uExact: u(1), uFrame: u(0),
    uGasMix: u(1.0), uStarMix: u(0.0), uStarQ: u(8.0), uStarS0: u(10 ** (0.4 * (36.57212566588 - 21.5))), uStarBal: u(V3(1, 1, 1)),
    uBg: u(V3(5 / 255, 7 / 255, 11 / 255)),
    uFadeDex: u(1.0), uStarKnee: u(0.75), uStarOcc: u(0.9),
    uSub: u(V2(0, 0)), uPxAng: u(0), uAccW: u(1), uLodC: u(V2(0, 0)), uNear: u(V2(0, 0)), uStarSat: u(1), uLumaLift: u(0),
    uVolK: u(0.25), uVolGain: u(1.0), uStarFloor: u(0.0), uGasW: u(1.0), uOccRange: u(V2(0.04, 0.45)), uCompMode: u(0),
    /* vel3d: packed velocity cubes (13 of the 16 texture units with the 9 cubes and the LUT), ±V of the linear encoding,
       the view (0 = none), and the weight's log window (column floor in integral mode, volume window in volume mode) */
    uVel0: u(e4), uVel1: u(e4), uVel2: u(e4), uVelHave: u(V3(0, 0, 0)), uVelV: u(1), uVq: u(0), uWWin: u(V2(0, 1)),
    /* TF volume mode (tf.js; the 14th texture unit): off by default, so every other mode is unchanged */
    uTF: u(tfTex), uTFOn: u(0), uTFWin: u(V2(0, 1)), uTF2D: u(0), uShade: u(0), uGradMax: u(0.5), uTFW: u(0), uGamma: u(0), uWRef: u(0),
    /* empty-space skipping (the 15th texture unit): uMacN = macrocells per axis of the bound packMacro texture, 0 = off */
    uMacro: u(e1), uMacN: u(0),
    /* CLOUDY c17.03 line emissivity LUT (used when applyEmissionMode(..., "cloudy") is enabled) */
    uEmisLut: u(e1), uEmisOn: u(0), uZRange: u(V2(-3, 1)), uEmisT: u(V2(3, 9)), uEmisZ: u(V2(-3, 1)),
    uEmisNH: u(V2(-7, 4)), uEmisDim: u(V3(61, 6, 56)), uEmisEps: u(V2(-48, -12)), uEmisDimZ: u(0)};
  const mat = new T.ShaderMaterial({glslVersion: T.GLSL3, vertexShader: VERT, fragmentShader: FRAG, uniforms,
    side: T.BackSide, transparent: true, depthWrite: false, depthTest: false,
    /* tune2: the refine frames blend into the accumulation target with weight uAccW (running mean) */
    blending: T.CustomBlending, blendEquation: T.AddEquation, blendSrc: T.SrcAlphaFactor, blendDst: T.OneMinusSrcAlphaFactor,
    blendSrcAlpha: T.OneFactor, blendDstAlpha: T.ZeroFactor});
  return {material: mat, uniforms, empty1: e1, empty4: e4, lutTex, tfTex};
}

/* ---- Story variant (explainer v2, DESIGN_final §3.4, U_stage) ------------------------------------------------------------
   The explorer's VERT/FRAG/makeMaterial above are untouched.
   FRAG_STORY reuses every helper of FRAG (decode, exact/fast sampling, level pick, LOD, TF lookup, shading, velocity) and
   replaces only main(), compiled with `#define STORY` (ShaderMaterial.defines). The story main is volume mode only: no stars,
   no integral or composite branches. What it adds:
   - two segments (uSeg 1 = near: camera -> entry of the travelling capsule; 0 = far: capsule entry -> box exit), each drawn
     into its own half-resolution target, so the near-field geometry (splats, ray cells, beam) is composited between them and
     fog in front of it dims it by exp(-tau) (C_eng P0-3);
   - the travelling capsule (uCap = l0, l1, r, edge about the ray uRayO + l uRayN): the volume weight is 1 - capF(p), the
     splats use capF at their centre (same function, js/stage/tube.js capsuleF), so f_vol + f_splat = 1 (C_eng P0-4);
   - depth fog to black (uFog: start, end distance from the camera, kpc) on the emission only (dark-sky rule, C_ux P0-3);
   - output = premultiplied (C, A) of the segment, blended into its target as an EMA by the constant blend alpha. */
const STORY_MAIN = `#ifdef STORY
uniform int uSeg; uniform vec3 uRayO, uRayN; uniform vec4 uCap; uniform vec2 uFog;
/* phase 1: focus radius about the probe (DESIGN §3.1 uFocus, C_ux P0-3 "lower the far-field gain with uFocus"): emission
   farther than r from uFocus.xyz fades to uFocusDim over r..2r; uFocus.w = 0 is a no-op */
uniform vec4 uFocus; uniform float uFocusDim;
/* phase 1b (review2 beauty H2, M2; S0.md §9 B10): uVelRest = (floor, ramp km/s): in vel mode the emission of gas at rest along the
   beam is scaled to floor and rises to 1 at |V| >= ramp, so only moving gas glows blue/red (floor 1 = off). uKnee = (start, top):
   hue-preserving soft knee on the max channel of the summed emission, for every mode (start >= top = off) */
uniform vec2 uVelRest, uKnee;
float focW(vec3 p) { if (uFocus.w <= 0.0) return 1.0; return mix(uFocusDim, 1.0, 1.0 - smoothstep(uFocus.w, 2.0 * uFocus.w, length(p - uFocus.xyz))); }
/* capsule weight: 1 inside the core, smooth to 0 over the outer edge fraction in radius and at both ends */
float capF(vec3 p) {
  if (uCap.z <= 0.0 || uCap.y <= uCap.x) return 0.0;
  vec3 q = p - uRayO; float l = dot(q, uRayN), rho = length(q - l * uRayN), e = max(uCap.w, 1e-3);
  float hl = 0.5 * (uCap.y - uCap.x), lc = 0.5 * (uCap.x + uCap.y);
  return (1.0 - smoothstep(uCap.z * (1.0 - e), uCap.z, rho)) * (1.0 - smoothstep(hl * (1.0 - e), hl, abs(l - lc))); }
/* entry/exit t of the capsule's bounding cylinder (radius r, l0 <= l <= l1) along o + t d; x > y when missed */
vec2 capT(vec3 o, vec3 d) {
  if (uCap.z <= 0.0 || uCap.y <= uCap.x) return vec2(1e9, -1e9);
  vec3 q = o - uRayO; float ol = dot(q, uRayN), dl = dot(d, uRayN); vec3 op = q - ol * uRayN, dp = d - dl * uRayN;
  float a = dot(dp, dp), b = dot(op, dp), c = dot(op, op) - uCap.z * uCap.z; vec2 tr;
  if (a < 1e-9) { if (c > 0.0) return vec2(1e9, -1e9); tr = vec2(-1e9, 1e9); }
  else { float disc = b * b - a * c; if (disc < 0.0) return vec2(1e9, -1e9); float s = sqrt(disc); tr = vec2((-b - s) / a, (-b + s) / a); }
  vec2 tl;
  if (abs(dl) < 1e-9) { if (ol < uCap.x || ol > uCap.y) return vec2(1e9, -1e9); tl = vec2(-1e9, 1e9); }
  else { float ta = (uCap.x - ol) / dl, tb = (uCap.y - ol) / dl; tl = vec2(min(ta, tb), max(ta, tb)); }
  return vec2(max(tr.x, tl.x), min(tr.y, tl.y)); }
void main() {
  vec3 o = uCamDisk, dv = vPos - uCamDisk;
  float dlen = length(dv);
  if (dlen < 1e-6) { fragColor = vec4(0.0); return; }
  if (!(dlen >= 1e-6)) { fragColor = vec4(0.0); return; }
  vec3 d = dv / dlen;
  d = mix(d, mix(vec3(-1e-7), vec3(1e-7), step(vec3(0.0), d)), vec3(lessThan(abs(d), vec3(1e-7))));
  vec2 tb = slab(o, d, uHalf.x); float t0 = max(tb.x, 0.0), t1 = tb.y;
  fragColor = vec4(0.0);
  if (!(uHalf.x > 0.0) || !(t1 > t0)) return;
  vec2 cp = capT(o, d); float ts = (cp.y > cp.x && cp.y > t0) ? clamp(cp.x, t0, t1) : t0;
  float ga = uSeg == 1 ? t0 : ts, gb = uSeg == 1 ? ts : t1;
  if (gb - ga <= 1e-4) return;
  bool velMode = uVq > 0; vec3 gHave = velMode ? min(uVelHave, uWHave) : uGasHave;
  if (gHave.x + gHave.y + gHave.z <= 0.0) return;
  bool tfW = !velMode && uTFW == 1 && uGamma > 0.0;
  float tspan = max(uTFWin.y - uTFWin.x, 1e-6), gdiv = 1.0 / max(uGradMax, 1e-6), wspan = max(uWWin.y - uWWin.x, 1e-6), span = max(uWin.y - uWin.x, 1e-6);
  vec2 s1 = slab(o, d, uHalf.y), s2 = slab(o, d, uHalf.z);
  if (s1.x >= s1.y) s1 = vec2(t1); if (s2.x >= s2.y) s2 = vec2(clamp(s1.x, t0, t1));
  float bp[6]; bp[0] = ga; bp[1] = clamp(s1.x, ga, gb); bp[2] = clamp(s2.x, bp[1], gb); bp[3] = clamp(s2.y, bp[2], gb); bp[4] = clamp(s1.y, bp[3], gb); bp[5] = gb;
  float jit = fract(52.9829189 * fract(dot(gl_FragCoord.xy + 5.588238 * float(uFrame & 63), vec2(0.06711056, 0.00583715))));
  vec3 C = vec3(0.0); float A = 0.0, kappa = uVolK * uOpacity * uOpacity; int it = 0; vec2 mk = maskT(o, d);
  if (!(uVolK > 0.0 && uOpacity > 0.0)) kappa = 0.0;
  for (int s = 0; s < 5; s++) {
    float ta = bp[s], tl = bp[s + 1] - ta; if (!(tl > 1e-7 * uHalf.x) || A > 0.99) continue;
    vec3 pm = o + d * (ta + 0.5 * tl);
    int lg = pick(gHave, pm, 3), lw = tfW ? pick(uWHave, pm, 3) : -1;
    float fp = uPxAng * max(length(pm - o), 1.0), mg = 1.0, mw = 1.0; int cg = -1, cw = -1;
    lg = lodLevel(gHave, pm, lg, fp, uLodC.x, cg, mg); lw = lodLevel(uWHave, pm, lw, fp, uLodC.x, cw, mw);
    if (lg < 0) continue;
    float nSafe = uN >= 1.0 ? uN : 1.0, spvSafe = uSpv > 1e-4 ? uSpv : 1e-4;
    float dt = 2.0 * (hl(lg) > 1e-9 ? hl(lg) : 1e-9) / nSafe / spvSafe;
    if (!(dt > tl / 4096.0)) dt = tl / 4096.0;
    int n = clamp(int(ceil(min(tl / dt, 4096.0))), 1, 4096); float h = tl / float(n);
    int k0 = 0;     /* L0-only segments: only the samples inside the mask sphere (as in main) */
    if (s == 0 || s == 4) { if (!(mk.y > ta && mk.x < ta + tl)) continue;
      k0 = max(0, int(clamp(floor((mk.x - ta) / h - jit), 0.0, float(n)))); n = min(n, int(clamp(ceil((mk.y - ta) / h - jit) + 1.0, 0.0, float(n)))); }
    for (int k = k0; k < 4096; k++) {
      if (k >= n || it >= 4096 || A > 0.99) break; it++;
      float tk = ta + (float(k) + jit) * h; vec3 p = o + d * tk;
      float nearF = uNear.y > uNear.x ? smoothstep(uNear.x, uNear.y, tk) : 1.0;
      float hw = h * nearF * (1.0 - capF(p)); if (!(hw > 0.0)) continue;
      float fogw = (uFog.y > uFog.x ? 1.0 - smoothstep(uFog.x, uFog.y, tk) : 1.0) * focW(p);
      if (velMode) {
        float w = wVal(p, lg); vec4 m = velVal(p, lg); if (cg >= 0) { w = mix(wVal(p, cg), w, mg); m = mix(velVal(p, cg), m, mg); }
        if (w > 0.0 && m.w > 1e-3) {
          // review H2 (story only): speed along the BEAM, V = -v.n (the exporter's spectral V; cube and n in the disk frame,
          // relative to SubhaloVel), so the fog colour matches the beads and the dips whatever the camera does
          float qv = uVq == 1 ? -dot(m.xyz / m.w, uRayN) : velQ(m.xyz / m.w, p, d), xw = clamp((log2(w) / LOG2_10 - uWWin.x) / wspan, 0.0, 1.0);
          float rw = mix(uVelRest.x, 1.0, smoothstep(0.0, max(uVelRest.y, 1e-3), abs(qv)));
          if (xw > 0.0) { float a = 1.0 - exp(-kappa * xw * xw * hw); C += (1.0 - A) * a * fogw * rw * lutc((qv - uWin.x) / span); A += (1.0 - A) * a; } }
      } else {
        float v = gasVal(p, lg); if (cg >= 0) v = mix(gasVal(p, cg), v, mg);
        float x = v > 0.0 ? (log2(v) / LOG2_10 - uTFWin.x) / tspan : -1.0;
        if (x >= 0.0) {
          vec3 g = vec3(0.0); float gn = 0.0;
          if (uTF2D == 1) { g = gradAt(p, lg); if (cg >= 0 && mg < 1.0) g = mix(gradAt(p, cg), g, mg); gn = length(g) * gdiv; }
          vec4 tf = tfAt(x, gn);
          if (tf.a > 0.0) {
            if (uShade > 0.0 && uTF2D != 1) { g = gradAt(p, lg); if (cg >= 0 && mg < 1.0) g = mix(gradAt(p, cg), g, mg); gn = length(g) * gdiv; }
            float a = 1.0 - exp(-kappa * tf.a * hw), W = 1.0;
            if (tfW && lw >= 0) { float w = wVal(p, lw); if (cw >= 0) w = mix(wVal(p, cw), w, mw); W = w > 0.0 ? exp2(clamp(uGamma * (log2(w) - LOG2_10 * uWRef), -40.0, 40.0)) : 0.0; }
            C += (1.0 - A) * a * W * fogw * shadeTF(tf.rgb, g, gn, d); A += (1.0 - A) * a; }
        }
      }
    }
  }
  vec3 e = min(C * uVolGain, vec3(1e30));
  e = max(e, vec3(0.0)); float m = max(e.r, max(e.g, e.b));
  float k0 = uKnee.x, k1 = uKnee.y;
  if (k1 > k0 && m > k0 && m > 0.0) e *= (k0 + (k1 - k0) * (1.0 - exp(-(m - k0) / (k1 - k0)))) / m;
  fragColor = vec4(min(e, vec3(1.0)), clamp(A, 0.0, 1.0));
}
#endif`;
export const FRAG_STORY = FRAG.slice(0, FRAG.indexOf("void main()")) + STORY_MAIN;

/* The story material: same uniforms as makeMaterial plus the story ones; drawn into a half-resolution target with an EMA
   blend (blendAlpha = the EMA weight; ConstantAlpha factors), so each target keeps a running mean of the jittered frames. */
export function makeStoryMaterial(T, opts = {}) {
  const base = makeMaterial(T, opts), V3 = (a, b, c) => new T.Vector3(a, b, c);
  Object.assign(base.uniforms, {uSeg: {value: 0}, uRayO: {value: V3(0, 0, 0)}, uRayN: {value: V3(0, 0, 1)},
    uCap: {value: new T.Vector4(0, 0, 0, 0.3)}, uFog: {value: new T.Vector2(0, 0)}, uFocus: {value: new T.Vector4(0, 0, 0, 0)}, uFocusDim: {value: 1},
    uVelRest: {value: new T.Vector2(1, 60)}, uKnee: {value: new T.Vector2(0.6, 1.0)}});
  base.material?.dispose?.();
  const mat = new T.ShaderMaterial({glslVersion: T.GLSL3, vertexShader: VERT, fragmentShader: FRAG_STORY, uniforms: base.uniforms,
    defines: {STORY: 1}, side: T.BackSide, transparent: true, depthWrite: false, depthTest: false,
    blending: T.CustomBlending, blendEquation: T.AddEquation, blendSrc: T.ConstantAlphaFactor, blendDst: T.OneMinusConstantAlphaFactor,
    blendSrcAlpha: T.ConstantAlphaFactor, blendDstAlpha: T.OneMinusConstantAlphaFactor});
  mat.blendAlpha = 1;
  return {...base, material: mat};
}

export function applyEmissionMode(frag, style = "offset") {
  let p = strictPatch(frag)
    .replace("bool weighted = !velMode && uKind == 1 && uMode == 0;",
      "bool weighted = !velMode && uKind == 1 && uMode == 0;\n  bool emisMode = !velMode && uMode == 2;");
  if (style === "cloudy") {
    return p
      .replace("uniform int uMacN;",
        "uniform int uMacN;\nuniform sampler3D uEmisLut; uniform int uEmisOn; uniform vec2 uZRange, uEmisT, uEmisZ, uEmisNH, uEmisEps; uniform vec3 uEmisDim; uniform float uEmisDimZ;")
      .replace("const float LOG2_10 = 3.321928094887362, LOG10_CM_PER_KPC = 21.489350545189;",
        "const float LOG2_10 = 3.321928094887362, LOG10_CM_PER_KPC = 21.489350545189, EMIS_EPS_REF = -25.0, EMIS_LOG10_4PI_ARCSEC2 = 11.7280614585;")
      .replace("float velQ(vec3 v, vec3 p, vec3 d) {",
        `/* CLOUDY c17.03 emission mode: Z cube reuses uVel0..2 (RedFormat) while uVel is idle, and uEmisLut holds the 3D (T, Z, nH) line table */
float zAt(vec3 p, int l) {
  if (l == 0 && length(p) > uMask0) return 0.0;
  float h = hl(l);
  if (uExact == 1) return l == 0 ? exact1(uVel0, p, h, uZRange) : l == 1 ? exact1(uVel1, p, h, uZRange) : exact1(uVel2, p, h, uZRange);
  return l == 0 ? fast1(uVel0, p, h, uZRange) : l == 1 ? fast1(uVel1, p, h, uZRange) : fast1(uVel2, p, h, uZRange); }
float zVal(vec3 p, int l) { float v = zAt(p, l), f = hv(uVelHave, l);
  if (f < 0.999) { int c = pick(uVelHave, p, l); v = mix(c >= 0 ? zAt(p, c) : 0.0, v, f); } return v; }
float cloudyLogEps(float lognH, float logZ, float logT) {
  vec3 uvw = (vec3(
    clamp((logT - uEmisT.x) / max(uEmisT.y - uEmisT.x, 1e-6), 0.0, 1.0) * (uEmisDim.x - 1.0) + 0.5,
    clamp((logZ - uEmisZ.x) / max(uEmisZ.y - uEmisZ.x, 1e-6), 0.0, 1.0) * (uEmisDim.y - 1.0) + 0.5,
    clamp((lognH - uEmisNH.x) / max(uEmisNH.y - uEmisNH.x, 1e-6), 0.0, 1.0) * (uEmisDim.z - 1.0) + 0.5
  )) / uEmisDim;
  return mix(uEmisEps.x, uEmisEps.y, texture(uEmisLut, uvw).r); }
float velQ(vec3 v, vec3 p, vec3 d) {`)
      .replace("int lg = gasOn ? pick(gHave, pm, 3) : -1, lw = (weighted || tfW) ? pick(uWHave, pm, 3) : -1, ls = starOn ? pick(uStarHave, pm, 3) : -1;",
        "int lg = gasOn ? pick(gHave, pm, 3) : -1, lw = (weighted || tfW || emisMode) ? pick(uWHave, pm, 3) : -1, ls = starOn ? pick(uStarHave, pm, 3) : -1;\n    int lz = emisMode ? pick(uVelHave, pm, 3) : -1;")
      .replace("float fp = uPxAng * max(length(pm - o), 1.0), mg = 1.0, mw = 1.0, ms = 1.0;",
        "float fp = uPxAng * max(length(o), 1e-4 * uHalf.x), mg = 1.0, mw = 1.0, ms = 1.0;")
      .replace("if (uOrtho == 1) fp = uPxAng;\n    lg = lodLevel(gHave, pm, lg, fp, uLodC.x, cg, mg); lw = lodLevel(uWHave, pm, lw, fp, uLodC.x, cw, mw);",
        "if (uOrtho == 1) fp = uPxAng;\n    float mz = 1.0; int cz = -1;\n    lg = lodLevel(gHave, pm, lg, fp, uLodC.x, cg, mg); lw = lodLevel(uWHave, pm, lw, fp, uLodC.x, cw, mw);\n    lz = lodLevel(uVelHave, pm, lz, fp, uLodC.x, cz, mz);")
      .replace(
        `        if (uMode == 0) {
          if (weighted) { float w = lw >= 0 ? wVal(p, lw) : 0.0; if (lw >= 0 && cw >= 0) w = mix(wVal(p, cw), w, mw); num += w * v * hw; den += w * hw; }
          else sumG += v * hw;
        } else if (tfMode) {`,
        `        if (uMode == 0) {
          if (weighted) { float w = lw >= 0 ? wVal(p, lw) : 0.0; if (lw >= 0 && cw >= 0) w = mix(wVal(p, cw), w, mw); num += w * v * hw; den += w * hw; }
          else sumG += v * hw;
        } else if (emisMode) {
          if (uEmisOn == 1 && v > 0.0 && lw >= 0) {
            float tv = wVal(p, lw); if (cw >= 0) tv = mix(wVal(p, cw), tv, mw);
            if (tv > 0.0) {
              float zv = lz >= 0 ? zVal(p, lz) : 0.0; if (lz >= 0 && cz >= 0) zv = mix(zVal(p, cz), zv, mz);
              float lognH = log2(v) / LOG2_10, logT = log2(tv) / LOG2_10, logZ = zv > 0.0 ? log2(zv) / LOG2_10 : 0.0;
              float logEps = cloudyLogEps(lognH, logZ, logT);
              sumG += exp2(LOG2_10 * (logEps - EMIS_EPS_REF)) * hw;
            }
          } else if (uEmisOn == 0) {
            float w = lw >= 0 ? wVal(p, lw) : v; if (lw >= 0 && cw >= 0) w = mix(wVal(p, cw), w, mw);
            sumG += w * v * hw;
          }
        } else if (tfMode) {`)
      .replace(
        "float lv = weighted ? (den > 0.0 && num > 0.0 ? log2(num / den) / LOG2_10 : -1e30) : (sumG > 0.0 ? log2(sumG) / LOG2_10 + LOG10_CM_PER_KPC : -1e30);",
        `float lv = weighted ? (den > 0.0 && num > 0.0 ? log2(num / den) / LOG2_10 : -1e30)
        : (emisMode && uEmisOn == 1) ? (sumG > 0.0 ? EMIS_EPS_REF + log2(sumG) / LOG2_10 + LOG10_CM_PER_KPC - EMIS_LOG10_4PI_ARCSEC2 - uEmisDimZ : -1e30)
        : (sumG > 0.0 ? log2(sumG) / LOG2_10 + LOG10_CM_PER_KPC : -1e30);`).src;
  }
  if (style === "shift") {
    return p
      .replace("uniform int uMode, uKind;", "uniform int uMode, uKind; uniform float uRedshift;")
      .replace("const float LOG2_10 = 3.321928094887362, LOG10_CM_PER_KPC = 21.489350545189;",
        "const float LOG2_10 = 3.321928094887362, LOG10_CM_PER_KPC = 21.489350545189, EPS_REF = -25.0, LOG10_4PI_ARCSEC2 = 11.7280614585;")
      .replace("if (uMode == 0) { float ww = w * hw; num += ww * qv; num2 += ww * qv * qv; den += ww; }",
        "if (uMode == 0 || uMode == 2) { float ww = (uMode == 2 ? w * w : w) * hw; num += ww * qv; num2 += ww * qv * qv; den += ww; sumG += w * hw; }")
      .replace("float lc = den > 0.0 ? log2(den) / LOG2_10 + LOG10_CM_PER_KPC : -1e30;",
        "float colW = uMode == 2 ? sumG : den;\n      float lc = colW > 0.0 ? log2(colW) / LOG2_10 + LOG10_CM_PER_KPC : -1e30;")
      .replace(
        `        if (uMode == 0) {
          if (weighted) { float w = lw >= 0 ? wVal(p, lw) : 0.0; if (lw >= 0 && cw >= 0) w = mix(wVal(p, cw), w, mw); num += w * v * hw; den += w * hw; }
          else sumG += v * hw;
        } else if (tfMode) {`,
        `        if (uMode == 0) {
          if (weighted) { float w = lw >= 0 ? wVal(p, lw) : 0.0; if (lw >= 0 && cw >= 0) w = mix(wVal(p, cw), w, mw); num += w * v * hw; den += w * hw; }
          else sumG += v * hw;
        } else if (emisMode) {
          sumG += v * hw;
        } else if (tfMode) {`)
      .replace(
        "float lv = weighted ? (den > 0.0 && num > 0.0 ? log2(num / den) / LOG2_10 : -1e30) : (sumG > 0.0 ? log2(sumG) / LOG2_10 + LOG10_CM_PER_KPC : -1e30);",
        "float lv = emisMode ? (sumG > 0.0 ? EPS_REF + log2(sumG) / LOG2_10 + LOG10_CM_PER_KPC - LOG10_4PI_ARCSEC2 - 4.0 * log2(1.0 + max(uRedshift, 0.0)) / LOG2_10 : -1e30) : weighted ? (den > 0.0 && num > 0.0 ? log2(num / den) / LOG2_10 : -1e30) : (sumG > 0.0 ? log2(sumG) / LOG2_10 + LOG10_CM_PER_KPC : -1e30);").src;
  }
  return p
    .replace("uniform int uMode, uKind;", "uniform int uMode, uKind; uniform float uEmisOffset;")
    .replace(
      `        if (uMode == 0) {
          if (weighted) { float w = lw >= 0 ? wVal(p, lw) : 0.0; if (lw >= 0 && cw >= 0) w = mix(wVal(p, cw), w, mw); num += w * v * hw; den += w * hw; }
          else sumG += v * hw;
        } else if (tfMode) {`,
      `        if (uMode == 0) {
          if (weighted) { float w = lw >= 0 ? wVal(p, lw) : 0.0; if (lw >= 0 && cw >= 0) w = mix(wVal(p, cw), w, mw); num += w * v * hw; den += w * hw; }
          else sumG += v * hw;
        } else if (emisMode) {
          sumG += v * hw;
        } else if (tfMode) {`)
    .replace(
      "float lv = weighted ? (den > 0.0 && num > 0.0 ? log2(num / den) / LOG2_10 : -1e30) : (sumG > 0.0 ? log2(sumG) / LOG2_10 + LOG10_CM_PER_KPC : -1e30);",
      "float lv = emisMode ? (sumG > 0.0 ? log2(sumG) / LOG2_10 + uEmisOffset : -1e30) : weighted ? (den > 0.0 && num > 0.0 ? log2(num / den) / LOG2_10 : -1e30) : (sumG > 0.0 ? log2(sumG) / LOG2_10 + LOG10_CM_PER_KPC : -1e30);").src;
}
