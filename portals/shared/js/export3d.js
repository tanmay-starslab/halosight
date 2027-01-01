// Publication-grade 3D & Spectra figure export module (docs/tng50/js/export3d.js).
// Follows the house publication-plots standard (pubplot.py / COS-GASS / M61 / SBI_CGM):
//   - Authentic Computer Modern typography (TeX cmr10, cmmi10, cmsy10, cmex10 vector glyph outlines via cm_font.js)
//   - Boxed axes on all 4 sides with inward-pointing major AND minor ticks on all 4 sides (top, bottom, left, right)
//   - Full-height vertical colorbar on the right of the 3D frame with inward ticks and rotated LaTeX math label + [units]
//   - Physical offset axes (\Delta x [kpc/pc], \Delta y [kpc/pc]), scale bar, R200c guide circle, sightline legend,
//     galaxy/simulation stamp, and wrapped Computer Modern caption block below the figure
//   - Exact 8-frame sub-pixel accumulated high-DPI render (default 400 dpi at 7.1 in double-column width)
//   - Zero-dependency vector PDF 1.4 generator (with PNG pHYs 400 dpi metadata on PNGs) + Copy LaTeX figure snippet.
import {lut} from "./colormaps.js";
import {buildTF, TF_W, TF_H} from "./tf.js";
import {CM_GLYPHS} from "./cm_font.js";
import {ionCubeModel, ionModelNote} from "./ion_cube_model.js";

const BG_HEX = "#05070b";
const BG_RGB = [5, 7, 11];
const ACC_N = 8;
const SUB = Array.from({length: ACC_N}, (_, i) =>
  i ? [((0.5 + i * 0.7548776662) % 1) - 0.5, ((0.5 + i * 0.5698402910) % 1) - 0.5] : [0, 0]
);

const hasOwn = (obj, key) => typeof key === "string" && Object.prototype.hasOwnProperty.call(obj, key);
function stripControlChars(str, keepXmlWhitespace = false) {
  const s = String(str ?? "");
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (keepXmlWhitespace) {
      if (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) continue;
    } else if (code < 0x20 || code === 0x7f) {
      continue;
    }
    out += s[i];
  }
  return out;
}
function sanitizeDownloadFilename(filename) {
  const raw = String(filename || "export");
  let out = "";
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    const code = raw.charCodeAt(i);
    out += (code === 0 || code === 10 || code === 13 || ch === "/" || ch === "\\") ? "_" : ch;
  }
  return out;
}
const escXml = s => stripControlChars(s, true)
  .replace(/[&<>"']/g, c => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;"})[c]);
const escHtml = s => String(s ?? "").replace(/[&<>"']/g, c => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"})[c]);
function sanitizeSafeHref(url) {
  const raw = stripControlChars(url, false).trim();
  if (!raw) return "#";
  if (/^(?:\/(?![/\\])|\.\.?\/|\?|#)/.test(raw)) return raw;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") return raw;
  } catch { /* fall through */ }
  return "#";
}
function sanitizePngDataUrl(url) {
  return typeof url === "string" && /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(url) ? url : "";
}
const LATEX_ESC_MAP = {
  "\\": "\\textbackslash{}",
  "#": "\\#",
  "$": "\\$",
  "%": "\\%",
  "&": "\\&",
  "_": "\\_",
  "{": "\\{",
  "}": "\\}",
  "^": "\\textasciicircum{}",
  "~": "\\textasciitilde{}",
};
export const escLatex = s => String(s ?? "").replace(/[\\#$%&_{}^~]/g, c => LATEX_ESC_MAP[c] || c);
const r2 = x => { const v = Math.round((+x || 0) * 100) / 100; return Object.is(v, -0) ? 0 : v; };

function decodePngDataUrl(dataUrl) {
  if (typeof dataUrl !== "string") return null;
  const prefix = "data:image/png;base64,";
  if (!dataUrl.startsWith(prefix)) return null;
  if (typeof atob !== "function") return null;
  let bin;
  try {
    bin = atob(dataUrl.slice(prefix.length));
  } catch {
    return null;
  }
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes.length >= 33 ? bytes : null;
}

function getStageBackdrop(viewer, oldBg) {
  const pfx = typeof viewer?.getPostFxState === "function" ? viewer.getPostFxState() : null;
  if (pfx?.backdrop === "paper-light") {
    return { hex: "#f4f3ee", rgb: [244, 243, 238], vec: [244 / 255, 243 / 255, 238 / 255] };
  }
  if (pfx?.backdrop === "pure-black") {
    return { hex: "#000000", rgb: [0, 0, 0], vec: [0, 0, 0] };
  }
  if (pfx?.backdrop === "deep-space") {
    return { hex: BG_HEX, rgb: BG_RGB, vec: [BG_RGB[0] / 255, BG_RGB[1] / 255, BG_RGB[2] / 255] };
  }
  if (
    oldBg &&
    Number.isFinite(oldBg.r) &&
    Number.isFinite(oldBg.g) &&
    Number.isFinite(oldBg.b) &&
    (oldBg.r > 0.5 || oldBg.g > 0.5 || oldBg.b > 0.5)
  ) {
    const cr = Math.max(0, Math.min(1, oldBg.r));
    const cg = Math.max(0, Math.min(1, oldBg.g));
    const cb = Math.max(0, Math.min(1, oldBg.b));
    const r = Math.round(cr * 255);
    const g = Math.round(cg * 255);
    const b = Math.round(cb * 255);
    return {
      hex: `#${r.toString(16).padStart(2, "0")}${g.toString(16).padStart(2, "0")}${b.toString(16).padStart(2, "0")}`,
      rgb: [r, g, b],
      vec: [cr, cg, cb],
    };
  }
  return { hex: BG_HEX, rgb: BG_RGB, vec: [BG_RGB[0] / 255, BG_RGB[1] / 255, BG_RGB[2] / 255] };
}

function triggerDownload(blob, filename) {
  if (
    typeof document === "undefined" ||
    !document.body ||
    !blob ||
    typeof URL === "undefined" ||
    typeof URL.createObjectURL !== "function"
  ) {
    return;
  }
  const a = document.createElement("a");
  const url = URL.createObjectURL(blob);
  a.href = url;
  a.download = sanitizeDownloadFilename(filename);
  document.body.appendChild(a);
  try {
    a.click();
  } finally {
    a.remove();
    if (typeof setTimeout === "function") {
      setTimeout(() => {
        try { URL.revokeObjectURL?.(url); } catch { /* ignore revoke errors */ }
      }, 5000);
    }
  }
}

/* ---- PNG 400 DPI pHYs chunk injector ---- */
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf, start, end) {
  let c = 0xffffffff;
  for (let i = start; i < end; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export function injectPngDpi(pngBytes, dpi = 400) {
  if (pngBytes == null) return new Uint8Array(0);
  const u8 = pngBytes instanceof Uint8Array ? pngBytes : new Uint8Array(pngBytes);
  // PNG signature (8 bytes) + IHDR chunk (4 len + 4 type + 13 data + 4 crc = 25 bytes) -> offset 33
  if (
    u8.length < 33 ||
    u8[0] !== 0x89 || u8[1] !== 0x50 || u8[2] !== 0x4e || u8[3] !== 0x47 ||
    u8[4] !== 0x0d || u8[5] !== 0x0a || u8[6] !== 0x1a || u8[7] !== 0x0a
  ) {
    return u8;
  }
  const safeDpi = Number(dpi);
  if (!Number.isFinite(safeDpi) || safeDpi <= 0) return u8;
  const ppm = Math.min(0xffffffff, Math.max(1, Math.round(safeDpi / 0.0254))); // 400 dpi = 15748 pixels per meter
  const phys = new Uint8Array(21);
  const dv = new DataView(phys.buffer);
  dv.setUint32(0, 9, false); // chunk data length = 9
  phys[4] = 0x70; phys[5] = 0x48; phys[6] = 0x59; phys[7] = 0x73; // "pHYs"
  dv.setUint32(8, ppm, false);
  dv.setUint32(12, ppm, false);
  phys[16] = 1; // unit = meter
  dv.setUint32(17, crc32(phys, 4, 17), false);

  const out = new Uint8Array(u8.length + 21);
  out.set(u8.subarray(0, 33), 0);
  out.set(phys, 33);
  out.set(u8.subarray(33), 54);
  return out;
}

/* ---- Computer Modern TeX Math & Typography Engine (cm_font.js) ---- */
const ION_TEX = {
  HI: "H\\,I", MgII: "Mg\\,II", SiII: "Si\\,II", CII: "C\\,II",
  SiIII: "Si\\,III", CIII: "C\\,III", SiIV: "Si\\,IV", CIV: "C\\,IV",
  NV: "N\\,V", OVI: "O\\,VI", NeVIII: "Ne\\,VIII", OVII: "O\\,VII"
};

function readGroup(s, i) {
  if (i >= s.length) return ["", i];
  if (s[i] === "{") {
    let depth = 1, j = i + 1;
    while (j < s.length && depth > 0) {
      if (s[j] === "{") depth++;
      else if (s[j] === "}") depth--;
      j++;
    }
    return [s.slice(i + 1, j - 1), j];
  }
  if (s[i] === "\\") {
    let j = i + 1;
    while (j < s.length && /[a-zA-Z]/.test(s[j])) j++;
    if (j === i + 1 && j < s.length) j++;
    return [s.slice(i, j), j];
  }
  return [s[i], i + 1];
}

// Parses a LaTeX-aware string into positioned Computer Modern glyphs in 1000-unit em space.
// Outside $...$, text is upright Roman (cmr10). Inside $...$, letters default to math italic (cmmi10)
// unless wrapped in \mathrm{...}. Supports _{...}, ^{...}, \, \; \quad and TeX symbols.
export function layoutCMText(str) {
  const s = String(str ?? "");
  const glyphs = [];
  let cursorX = 0;

  const lookupGlyph = (fontKey, name) => {
    const f = CM_GLYPHS[fontKey] || CM_GLYPHS.r;
    return f[name] || CM_GLYPHS.r[name] || CM_GLYPHS.r[" "] || [333.3, ""];
  };

  const emitSeq = (text, inMath, forceRoman, scale, yOff) => {
    let i = 0;
    while (i < text.length) {
      const ch = text[i];
      if (ch === "$") {
        inMath = !inMath;
        i++;
        continue;
      }
      if (ch === "{") {
        const [grp, nextI] = readGroup(text, i);
        emitSeq(grp, inMath, forceRoman, scale, yOff);
        i = nextI;
        continue;
      }
      if (ch === "_" || ch === "^") {
        if (!inMath && ch === "_") {
          const [adv] = lookupGlyph("r", "-");
          glyphs.push({d: "M40 -120L520 -120L520 -65L40 -65Z", x: cursorX, y: yOff, scale, adv: 560});
          cursorX += 560 * scale;
          i++;
          continue;
        }
        const isSub = ch === "_";
        const [grp, nextI] = readGroup(text, i + 1);
        const subScale = scale * 0.7;
        const subY = yOff + (isSub ? -180 * scale : 380 * scale);
        const savedX = cursorX;
        emitSeq(grp, inMath, forceRoman, subScale, subY);
        i = nextI;
        // Check if immediately followed by the opposite script (^ after _ or _ after ^)
        if (i < text.length && ((isSub && text[i] === "^") || (!isSub && text[i] === "_"))) {
          const afterFirstX = cursorX;
          const isSub2 = text[i] === "_";
          const [grp2, nextI2] = readGroup(text, i + 1);
          cursorX = savedX;
          emitSeq(grp2, inMath, forceRoman, subScale, yOff + (isSub2 ? -180 * scale : 380 * scale));
          cursorX = Math.max(afterFirstX, cursorX);
          i = nextI2;
        }
        continue;
      }
      if (ch === "\\") {
        if (text[i + 1] === ",") { cursorX += 167 * scale; i += 2; continue; }
        if (text[i + 1] === ";" || text[i + 1] === " ") { cursorX += 278 * scale; i += 2; continue; }
        if (text[i + 1] === "_") {
          glyphs.push({d: "M40 -120L520 -120L520 -65L40 -65Z", x: cursorX, y: yOff, scale, adv: 560});
          cursorX += 560 * scale;
          i += 2;
          continue;
        }
        if ("#$%&{}".includes(text[i + 1] || "")) {
          const lit = text[i + 1];
          const [adv, d] = lookupGlyph("r", lit);
          if (d) glyphs.push({d, x: cursorX, y: yOff, scale, adv});
          cursorX += adv * scale;
          i += 2;
          continue;
        }
        let j = i + 1;
        while (j < text.length && /[a-zA-Z]/.test(text[j])) j++;
        const cmd = text.slice(i + 1, j);
        i = j;
        if (cmd === "textbackslash" || cmd === "textasciicircum" || cmd === "textasciitilde") {
          if (text[i] === "{" && text[i + 1] === "}") i += 2;
          const lit = cmd === "textbackslash" ? "\\" : cmd === "textasciicircum" ? "^" : "~";
          const [adv, d] = lookupGlyph("r", lit);
          if (d) glyphs.push({d, x: cursorX, y: yOff, scale, adv});
          cursorX += adv * scale;
          continue;
        }
        if (cmd === "mathrm" || cmd === "rm" || cmd === "text" || cmd === "texttt") {
          const [grp, nextI] = readGroup(text, i);
          emitSeq(grp, inMath, true, scale, yOff);
          i = nextI;
          continue;
        }
        if (cmd === "log" || cmd === "ln" || cmd === "sin" || cmd === "cos" || cmd === "tan" || cmd === "min" || cmd === "max") {
          emitSeq(cmd, false, true, scale, yOff);
          if (i < text.length && text[i] !== "_" && text[i] !== "^" && text[i] !== "(") cursorX += 120 * scale;
          continue;
        }
        const SYM_MAP = {
          Delta: ["r", "Delta"],
          sigma: ["i", "sigma"], mu: ["i", "mu"], phi: ["i", "phi"], varphi: ["i", "varphi"],
          gamma: ["i", "gamma"], alpha: ["i", "alpha"], beta: ["i", "beta"], lambda: ["i", "lambda"],
          rho: ["i", "rho"], tau: ["i", "tau"],
          odot: ["sy", "odot"], propto: ["sy", "propto"], times: ["sy", "times"], cdot: ["sy", "cdot"],
          pm: ["sy", "pm"], approx: ["sy", "approx"], circ: ["sy", "circ"],
          ast: ["sy", "ast"], star: ["sy", "star"],
          langle: ["ex", "langle"], rangle: ["ex", "rangle"]
        };
        if (hasOwn(SYM_MAP, cmd)) {
          const [fk, gk] = SYM_MAP[cmd];
          const [adv, d] = lookupGlyph(fk, gk);
          if (d) glyphs.push({d, x: cursorX, y: yOff, scale, adv});
          cursorX += adv * scale;
          continue;
        }
        continue;
      }
      // Unicode symbol shorthands
      if (ch === "Δ") { const [adv, d] = lookupGlyph("r", "Delta"); if (d) glyphs.push({d, x: cursorX, y: yOff, scale, adv}); cursorX += adv * scale; i++; continue; }
      if (ch === "σ") { const [adv, d] = lookupGlyph("i", "sigma"); if (d) glyphs.push({d, x: cursorX, y: yOff, scale, adv}); cursorX += adv * scale; i++; continue; }
      if (ch === "μ") { const [adv, d] = lookupGlyph("i", "mu"); if (d) glyphs.push({d, x: cursorX, y: yOff, scale, adv}); cursorX += adv * scale; i++; continue; }
      if (ch === "φ") { const [adv, d] = lookupGlyph("i", "phi"); if (d) glyphs.push({d, x: cursorX, y: yOff, scale, adv}); cursorX += adv * scale; i++; continue; }
      if (ch === "γ") { const [adv, d] = lookupGlyph("i", "gamma"); if (d) glyphs.push({d, x: cursorX, y: yOff, scale, adv}); cursorX += adv * scale; i++; continue; }
      if (ch === "⟨") { const [adv, d] = lookupGlyph("ex", "langle"); if (d) glyphs.push({d, x: cursorX, y: yOff, scale, adv}); cursorX += adv * scale; i++; continue; }
      if (ch === "⟩") { const [adv, d] = lookupGlyph("ex", "rangle"); if (d) glyphs.push({d, x: cursorX, y: yOff, scale, adv}); cursorX += adv * scale; i++; continue; }
      if (ch === "☉") { const [adv, d] = lookupGlyph("sy", "odot"); if (d) glyphs.push({d, x: cursorX, y: yOff, scale, adv}); cursorX += adv * scale; i++; continue; }
      if (ch === "∝") { const [adv, d] = lookupGlyph("sy", "propto"); if (d) glyphs.push({d, x: cursorX, y: yOff, scale, adv}); cursorX += adv * scale; i++; continue; }
      if (ch === "±") { const [adv, d] = lookupGlyph("sy", "pm"); if (d) glyphs.push({d, x: cursorX, y: yOff, scale, adv}); cursorX += adv * scale; i++; continue; }
      if (ch === "×") { const [adv, d] = lookupGlyph("sy", "times"); if (d) glyphs.push({d, x: cursorX, y: yOff, scale, adv}); cursorX += adv * scale; i++; continue; }
      if (ch === "°") { const [adv, d] = lookupGlyph("sy", "circ"); if (d) glyphs.push({d, x: cursorX, y: yOff + 380 * scale, scale: scale * 0.7, adv}); cursorX += adv * scale * 0.7; i++; continue; }
      if (ch === "−" || (ch === "-" && (inMath || /^[\d.]/.test(text.slice(i + 1))) && !(i > 0 && /[a-zA-Z0-9]/.test(text[i - 1]) && !inMath))) {
        const [adv, d] = lookupGlyph("sy", "minus");
        if (d) glyphs.push({d, x: cursorX, y: yOff, scale, adv});
        cursorX += adv * scale;
        i++;
        continue;
      }
      if (ch === "*") { const [adv, d] = lookupGlyph("sy", "*"); if (d) glyphs.push({d, x: cursorX, y: yOff, scale, adv}); cursorX += adv * scale; i++; continue; }
      if (ch === " ") {
        cursorX += (inMath ? 220 : 333.3) * scale;
        i++;
        continue;
      }
      const useItalic = inMath && !forceRoman && /[a-zA-Z]/.test(ch);
      const fk = useItalic ? "i" : "r";
      const [adv, d] = lookupGlyph(fk, ch);
      if (d) glyphs.push({d, x: cursorX, y: yOff, scale, adv});
      cursorX += adv * scale;
      i++;
    }
  };

  emitSeq(s, false, false, 1.0, 0.0);
  return {glyphs, widthEm: cursorX / 1000};
}

export function measureCMText(str, fontSizePt) {
  const fs = Number(fontSizePt);
  if (!Number.isFinite(fs) || fs <= 0) return 0;
  return layoutCMText(str).widthEm * fs;
}

// Parse path string "M... L... Q... C... Z" into command tokens
function parseGlyphOps(d) {
  const ops = [];
  const re = /([MLQCZ])([^MLQCZ]*)/g;
  let m;
  while ((m = re.exec(d)) !== null) {
    const type = m[1];
    const nums = m[2].trim() ? m[2].trim().split(/\s+/).map(Number) : [];
    ops.push([type, nums]);
  }
  return ops;
}

// Render Computer Modern string onto a 2D Canvas context (y-down coordinates)
export function drawCMCanvas(ctx, str, x, y, fontSizePx, opts = {}) {
  const {align = "left", color = "#111111", rotateDeg = 0} = opts && typeof opts === "object" ? opts : {};
  const fs = Number(fontSizePx), px = Number(x), py = Number(y);
  if (!ctx || !Number.isFinite(fs) || fs <= 0 || !Number.isFinite(px) || !Number.isFinite(py)) return 0;
  const rot = Number.isFinite(+rotateDeg) ? +rotateDeg : 0;
  const layout = layoutCMText(str);
  const totalW = layout.widthEm * fs;
  ctx.save();
  ctx.translate(px, py);
  if (rot) ctx.rotate((rot * Math.PI) / 180);
  let x0 = 0;
  if (align === "center") x0 = -totalW / 2;
  else if (align === "right") x0 = -totalW;

  ctx.fillStyle = color;
  const unit = fs / 1000;
  for (const g of layout.glyphs) {
    if (!g.d) continue;
    const gx = x0 + g.x * unit;
    const gy = -g.y * unit;
    const gs = g.scale * unit;
    ctx.beginPath();
    for (const [type, n] of parseGlyphOps(g.d)) {
      if (type === "M") ctx.moveTo(gx + n[0] * gs, gy - n[1] * gs);
      else if (type === "L") ctx.lineTo(gx + n[0] * gs, gy - n[1] * gs);
      else if (type === "Q") ctx.quadraticCurveTo(gx + n[0] * gs, gy - n[1] * gs, gx + n[2] * gs, gy - n[3] * gs);
      else if (type === "C") ctx.bezierCurveTo(gx + n[0] * gs, gy - n[1] * gs, gx + n[2] * gs, gy - n[3] * gs, gx + n[4] * gs, gy - n[5] * gs);
      else if (type === "Z") ctx.closePath();
    }
    ctx.fill();
  }
  ctx.restore();
  return totalW;
}

// Render Computer Modern string into PDF 1.4 vector path commands (y-up coordinates!)
// Converts quadratic Beziers (Q x1 y1 x2 y2) to exact cubic Beziers (c) for PDF 1.4.
export function drawCMPdf(cmds, str, x, y, fontSizePt, opts = {}) {
  const {align = "left", rgb = [0.07, 0.07, 0.07], rotateDeg = 0} = opts && typeof opts === "object" ? opts : {};
  const fs = Number(fontSizePt), sx = Number(x), sy = Number(y);
  if (!Array.isArray(cmds) || !Number.isFinite(fs) || fs <= 0 || !Number.isFinite(sx) || !Number.isFinite(sy)) return 0;
  const rot = Number.isFinite(+rotateDeg) ? +rotateDeg : 0;
  const rgbSafe = Array.isArray(rgb) && rgb.length >= 3
    ? rgb.slice(0, 3).map(v => Number.isFinite(+v) ? Math.max(0, Math.min(1, +v)) : 0)
    : [0.07, 0.07, 0.07];
  const layout = layoutCMText(str);
  const totalW = layout.widthEm * fs;
  let x0 = 0;
  if (align === "center") x0 = -totalW / 2;
  else if (align === "right") x0 = -totalW;

  const rad = (rot * Math.PI) / 180;
  const cos = Math.cos(rad), sin = Math.sin(rad);
  const tx = (px, py) => +(sx + px * cos - py * sin).toFixed(2);
  const ty = (px, py) => +(sy + px * sin + py * cos).toFixed(2);

  cmds.push("q", `${rgbSafe[0].toFixed(3)} ${rgbSafe[1].toFixed(3)} ${rgbSafe[2].toFixed(3)} rg`);
  const unit = fs / 1000;
  for (const g of layout.glyphs) {
    if (!g.d) continue;
    const gx = x0 + g.x * unit;
    const gy = g.y * unit;
    const gs = g.scale * unit;
    let cx = 0, cy = 0;
    for (const [type, n] of parseGlyphOps(g.d)) {
      if (type === "M") {
        cx = gx + n[0] * gs; cy = gy + n[1] * gs;
        cmds.push(`${tx(cx, cy)} ${ty(cx, cy)} m`);
      } else if (type === "L") {
        cx = gx + n[0] * gs; cy = gy + n[1] * gs;
        cmds.push(`${tx(cx, cy)} ${ty(cx, cy)} l`);
      } else if (type === "Q") {
        const qx = gx + n[0] * gs, qy = gy + n[1] * gs;
        const ex = gx + n[2] * gs, ey = gy + n[3] * gs;
        const c1x = cx + (2 / 3) * (qx - cx), c1y = cy + (2 / 3) * (qy - cy);
        const c2x = ex + (2 / 3) * (qx - ex), c2y = ey + (2 / 3) * (qy - ey);
        cmds.push(`${tx(c1x, c1y)} ${ty(c1x, c1y)} ${tx(c2x, c2y)} ${ty(c2x, c2y)} ${tx(ex, ey)} ${ty(ex, ey)} c`);
        cx = ex; cy = ey;
      } else if (type === "C") {
        const c1x = gx + n[0] * gs, c1y = gy + n[1] * gs;
        const c2x = gx + n[2] * gs, c2y = gy + n[3] * gs;
        const ex = gx + n[4] * gs, ey = gy + n[5] * gs;
        cmds.push(`${tx(c1x, c1y)} ${ty(c1x, c1y)} ${tx(c2x, c2y)} ${ty(c2x, c2y)} ${tx(ex, ey)} ${ty(ex, ey)} c`);
        cx = ex; cy = ey;
      } else if (type === "Z") {
        cmds.push("h");
      }
    }
    cmds.push("f");
  }
  cmds.push("Q");
  return totalW;
}

// Render Computer Modern string into SVG <g><path .../></g> elements (y-down coordinates)
export function drawCMSvg(str, x, y, fontSizePx, opts = {}) {
  const {align = "left", color = "#111111", rotateDeg = 0} = opts && typeof opts === "object" ? opts : {};
  const fs = Number(fontSizePx);
  if (!Number.isFinite(fs) || fs <= 0) return "";
  const sx = Number.isFinite(+x) ? +x : 0;
  const sy = Number.isFinite(+y) ? +y : 0;
  const rot = Number.isFinite(+rotateDeg) ? +rotateDeg : 0;
  const layout = layoutCMText(str);
  const totalW = layout.widthEm * fs;
  let x0 = 0;
  if (align === "center") x0 = -totalW / 2;
  else if (align === "right") x0 = -totalW;

  const unit = fs / 1000;
  const paths = [];
  for (const g of layout.glyphs) {
    if (!g.d) continue;
    const gx = +(x0 + g.x * unit).toFixed(2);
    const gy = +(-g.y * unit).toFixed(2);
    const gs = +(g.scale * unit).toFixed(4);
    paths.push(`<path transform="translate(${gx},${gy}) scale(${gs},-${gs})" d="${g.d}"/>`);
  }
  const tr = rot ? `translate(${sx.toFixed(2)},${sy.toFixed(2)}) rotate(${rot})` : `translate(${sx.toFixed(2)},${sy.toFixed(2)})`;
  return `<g transform="${tr}" fill="${escXml(color)}">${paths.join("")}</g>`;
}

// Word-wrap a LaTeX-aware string to a maximum width in points using Computer Modern metrics.
// Keeps inline $...$ math expressions balanced across line breaks so math mode never leaks to the next line.
export function wrapCMText(str, fontSizePt, maxWidthPt) {
  const trimmed = String(str ?? "").trim();
  if (!trimmed) return [];
  const fs = Number(fontSizePt), maxW = Number(maxWidthPt);
  if (!Number.isFinite(fs) || fs <= 0 || !Number.isFinite(maxW) || maxW <= 0) return [trimmed];
  const words = trimmed.split(/\s+/);
  const lines = [];
  let cur = "";
  const hasOddDollars = s => ((s.match(/\$/g) || []).length % 2) === 1;
  for (const w of words) {
    const cand = cur ? `${cur} ${w}` : w;
    const measureCand = hasOddDollars(cand) ? `${cand}$` : cand;
    if (cur && measureCMText(measureCand, fs) > maxW) {
      if (hasOddDollars(cur)) {
        lines.push(`${cur}$`);
        cur = `$${w}`;
      } else {
        lines.push(cur);
        cur = w;
      }
    } else {
      cur = cand;
    }
  }
  if (cur) lines.push(hasOddDollars(cur) ? `${cur}$` : cur);
  return lines;
}

/* ---- Scene metadata & naming helpers ---- */
const DUST_LAW_NAMES = {
  skirt: "SKIRT (THEMIS + Henyey-Greenstein scattering)",
  temet: "Temet MW (Cardelli+89 + scattering)",
  calzetti: "Calzetti+00 starburst",
  cardelli: "Cardelli+89 Milky Way",
  pei: "FIRE Studio (Pei+92)"
};

const DUST_LAW_SHORT = {
  skirt: "SKIRT THEMIS",
  temet: "Cardelli+89 MW",
  calzetti: "Calzetti+00",
  cardelli: "CCM89 MW",
  pei: "Pei+92"
};

export function sceneMeta(viewer) {
  const v = viewer && typeof viewer === "object" ? viewer : {};
  const snap = (typeof v.getSceneSnapshot === "function" ? v.getSceneSnapshot() : null) || {};
  const app = v.app || (typeof window !== "undefined" ? window.tngApp : null);
  const cfg = app?.config || {};
  const g = cfg.galaxy || v.manifest?.galaxy || {};
  const galId = (typeof app?.galaxy === "function" ? app.galaxy() : null) ?? g.subhalo_id ?? g.id ?? "galaxy";
  const gixList = Array.isArray(cfg.galaxies?.list) ? cfg.galaxies.list : [];
  const gixEntry = gixList.find(e => String(e?.id) === String(galId)) || null;
  const simRaw = String(gixEntry?.sim || g.sim || (/^m\d|^Romeo|^Juliet|^Romulus|^Remus|^Thelma|^Louise/i.test(String(galId)) ? "FIRE-2" : /^simba\d+_/i.test(String(galId)) ? "SIMBA" : /^(?:Au(?:\d+|L\d+|D\d+)(?:_L\d+)?|auriga_)/i.test(String(galId)) ? "Auriga" : /^tng100_/i.test(String(galId)) ? "TNG100-1" : /^tng300_/i.test(String(galId)) ? "TNG300-1" : /^illustris1?_/i.test(String(galId)) ? "Illustris-1" : /^agora_/i.test(String(galId)) ? "AGORA" : /^camels_/i.test(String(galId)) ? "CAMELS" : "TNG50-1"));
  const isFire = /fire/i.test(simRaw);
  const isSimba = /simba/i.test(simRaw) && !/camels/i.test(simRaw);
  const isAuriga = /auriga/i.test(simRaw);
  const isTng100 = /tng100/i.test(simRaw);
  const isTng300 = /tng300/i.test(simRaw);
  const isIllustris = /illustris/i.test(simRaw) && !/tng|camels/i.test(simRaw);
  const isAgora = /agora/i.test(simRaw);
  const isCamels = /camels|eagle|astrid/i.test(simRaw);
  const prefix = isFire ? "fire2" : isSimba ? "simba" : isAuriga ? "auriga" : isTng100 ? "tng100" : isTng300 ? "tng300" : isIllustris ? "illustris" : isAgora ? "agora" : isCamels ? "camels" : "tng50";
  const noun = (isFire || isAuriga || isAgora || isCamels) ? "Halo" : isSimba ? "Galaxy" : "Subhalo";
  const nounLower = noun.toLowerCase();
  const snapshot = g.snapshot ?? g.snap ?? gixEntry?.snapshot ?? (isFire ? 600 : isSimba ? 151 : isAuriga ? 127 : isIllustris ? 135 : isAgora ? 336 : isCamels ? 90 : 99);
  const rawZ = g.redshift ?? gixEntry?.redshift ?? 0;
  const z = Number.isFinite(+rawZ) ? +rawZ : 0;
  const species = v.species || snap.species || "nH";
  const mode = v.mode || snap.mode || "integral";
  const estimate = (mode !== "emission" && v.manifest?.gas?.fields?.[species]?.sfr_estimate) || "";
  const rawR200c = [v.frame?.R200c, gixEntry?.R200c, g.R200c_kpc].find(x => Number.isFinite(+x) && +x > 0);
  const R200c = rawR200c !== undefined ? +rawR200c : null;
  const rawMstar = gixEntry?.Mstar ?? g.Mstar_Msun ?? g.Mstar ?? null;
  const rawM200c = gixEntry?.M200c ?? g.M200c_Msun ?? g.M200c ?? null;
  const logMstar = g.log_Mstar ?? g.logMstar ?? (Number.isFinite(+rawMstar) && +rawMstar > 0 ? +(Math.log10(+rawMstar)).toFixed(2) : null);
  const logM200c = g.log_M200c ?? g.logM200c ?? (Number.isFinite(+rawM200c) && +rawM200c > 0 ? +(Math.log10(+rawM200c)).toFixed(2) : null);
  const sfr = gixEntry?.SFR ?? g.SFR_Msun_yr ?? g.SFR ?? null;
  const dustLaw = snap.layers?.dustLaw || "skirt";
  const dustLawName = hasOwn(DUST_LAW_NAMES, dustLaw) ? DUST_LAW_NAMES[dustLaw] : DUST_LAW_NAMES.skirt;
  const dustLawShort = hasOwn(DUST_LAW_SHORT, dustLaw) ? DUST_LAW_SHORT[dustLaw] : DUST_LAW_SHORT.skirt;
  // The ion a view draws, or weights its velocities with.
  const ion = mode === "emission" ? "" : ["vlos", "vr", "vphi", "vmag", "sigmalos"].includes(species) ? (v.weightBound || v.weight || snap.weight) : species;
  const note = ionModelNote(ionCubeModel(v.manifest, ion)), ionNote = note && ` ${note}`;
  return {
    prefix, sim: simRaw, isFire, snapshot, noun, nounLower, galId, z, species, mode, estimate,
    R200c, logMstar, logM200c, sfr, dustLaw, dustLawName, dustLawShort, ionNote, snap, app
  };
}

export function formatGalaxyHeaderLines(m) {
  const meta = m && typeof m === "object" ? m : {};
  const zNum = Number.isFinite(+meta.z) ? +meta.z : 0;
  const line1 = `${escLatex(meta.sim)} (Snap ${escLatex(meta.snapshot ?? "")})    ${escLatex(meta.noun)} ${escLatex(meta.galId)}    $z = ${zNum.toFixed(2)}$`;
  const props = [];
  if (meta.logMstar !== null && meta.logMstar !== undefined && Number.isFinite(+meta.logMstar)) {
    props.push(`$\\log_{10}(M_{*}/\\mathrm{M}_{\\odot}) = ${(+meta.logMstar).toFixed(2)}$`);
  }
  if (meta.logM200c !== null && meta.logM200c !== undefined && Number.isFinite(+meta.logM200c)) {
    props.push(`$\\log_{10}(M_{200\\mathrm{c}}/\\mathrm{M}_{\\odot}) = ${(+meta.logM200c).toFixed(2)}$`);
  }
  if (meta.R200c > 0) props.push(`$R_{200\\mathrm{c}} = ${Math.round(meta.R200c)}\\ \\mathrm{kpc}$`);
  const line2 = props.join("    ");
  return {line1, line2};
}

export function buildFilename(viewer, W, H, ext) {
  const {prefix, galId, species, mode, estimate} = sceneMeta(viewer);
  const cleanGal = String(galId).replace(/[^a-zA-Z0-9_-]/g, "") || "galaxy";
  const cleanSp = (String(species).replace(/[^a-zA-Z0-9_-]/g, "") || "field") + (estimate ? "_estimated_from_gas_density" : "");
  const cleanMd = String(mode).replace(/[^a-zA-Z0-9_-]/g, "") || "mode";
  const cleanExt = String(ext ?? "bin").replace(/[^a-zA-Z0-9]/g, "") || "bin";
  if (Number.isFinite(+W) && +W > 0 && Number.isFinite(+H) && +H > 0) {
    return `${prefix}_${cleanGal}_${cleanSp}_${cleanMd}_${Math.round(+W)}x${Math.round(+H)}.${cleanExt}`;
  }
  return `${prefix}_${cleanGal}_${cleanSp}_${cleanMd}.${cleanExt}`;
}

export function buildDeepLink(viewer) {
  if (typeof viewer?.getDeepLink === "function") return viewer.getDeepLink();
  const snap = (typeof viewer?.getSceneSnapshot === "function" ? viewer.getSceneSnapshot() : null) || {};
  const loc = typeof location !== "undefined" ? location : {origin: "https://galaxies.tanmaysingh.uk", pathname: "/tng50/", search: "", hash: ""};
  const parts = String(loc.search || "").replace(/^\?/, "").split("&").filter(x => x && !/^(cam|pv|tf|proj|fov|oz|ot)=/.test(x));
  if (snap.camera && typeof snap.camera === "object") {
    const c = Array.isArray(snap.camera.position) && snap.camera.position.length >= 3 ? snap.camera.position.slice(0, 3) : [0, 0, 520];
    const u = Array.isArray(snap.camera.up) && snap.camera.up.length >= 3 ? snap.camera.up.slice(0, 3) : [0, 1, 0];
    parts.push("cam=" + [...c, ...u].map(r2).join(","));
    if (snap.camera.projection === "ortho") {
      parts.push("proj=ortho");
      if (Number.isFinite(+snap.camera.orthoZoom) && Math.abs(+snap.camera.orthoZoom - 1) > 1e-4) {
        parts.push("oz=" + (+(+snap.camera.orthoZoom).toFixed(4)));
      }
      if (Number.isFinite(+snap.camera.orthoTop) && +snap.camera.orthoTop > 0) {
        parts.push("ot=" + (+(+snap.camera.orthoTop).toFixed(4)));
      }
    }
    if (Number.isFinite(+snap.camera.fov) && Math.round(+snap.camera.fov) !== 22) {
      parts.push("fov=" + Math.round(+snap.camera.fov));
    }
  }
  if (
    Array.isArray(snap.pivot) &&
    snap.pivot.length >= 3 &&
    Number.isFinite(+snap.pivot[0]) &&
    Number.isFinite(+snap.pivot[1]) &&
    Number.isFinite(+snap.pivot[2]) &&
    Math.hypot(+snap.pivot[0], +snap.pivot[1], +snap.pivot[2]) > 0.5
  ) {
    parts.push("pv=" + snap.pivot.slice(0, 3).map(x => Math.round(+x * 10) / 10).join(","));
  }
  if (snap.mode === "volume" && snap.species) {
    parts.push("tf=" + (snap.tfEncoded ? `${snap.species}~${snap.tfEncoded}` : snap.species));
  }
  const q = parts.join("&");
  const hash = loc.hash || "#tab=3d";
  return `${loc.origin || ""}${loc.pathname || "/tng50/"}${q ? "?" + q : ""}${hash.includes("tab=3d") ? hash : (hash ? hash + "&tab=3d" : "#tab=3d")}`;
}

function isOrthoCamera(cam) {
  return Boolean(cam && (cam.isOrthographicCamera || !Number.isFinite(cam.fov)));
}

function getCameraViewHeightKpc(cam, target, fallbackSnapCam) {
  const tgt = target || {x: 0, y: 0, z: 0};
  const tx = Array.isArray(tgt) ? (Number.isFinite(+tgt[0]) ? +tgt[0] : 0) : (Number.isFinite(+tgt.x) ? +tgt.x : 0);
  const ty = Array.isArray(tgt) ? (Number.isFinite(+tgt[1]) ? +tgt[1] : 0) : (Number.isFinite(+tgt.y) ? +tgt.y : 0);
  const tz = Array.isArray(tgt) ? (Number.isFinite(+tgt[2]) ? +tgt[2] : 0) : (Number.isFinite(+tgt.z) ? +tgt.z : 0);
  const pos = cam?.position || fallbackSnapCam?.position;
  const px = Array.isArray(pos) ? (Number.isFinite(+pos[0]) ? +pos[0] : 0) : (Number.isFinite(+pos?.x) ? +pos.x : 0);
  const py = Array.isArray(pos) ? (Number.isFinite(+pos[1]) ? +pos[1] : 0) : (Number.isFinite(+pos?.y) ? +pos.y : 0);
  const pz = Array.isArray(pos) ? (Number.isFinite(+pos[2]) ? +pos[2] : 520) : (Number.isFinite(+pos?.z) ? +pos.z : 520);
  const rawD = Math.hypot(px - tx, py - ty, pz - tz);
  const d = Number.isFinite(rawD) ? rawD : 520;
  if (isOrthoCamera(cam)) {
    const top = Number(cam.top);
    const bottom = Number(cam.bottom);
    const zoom = Math.max(1e-6, Number.isFinite(+cam.zoom) && +cam.zoom > 0 ? +cam.zoom : 1);
    const span = Number.isFinite(top) && Number.isFinite(bottom) && Math.abs(top - bottom) > 1e-12
      ? Math.abs(top - bottom)
      : 200;
    return {d, fovH: span / zoom, isOrtho: true, fovDeg: null};
  }
  if (!cam && fallbackSnapCam?.projection === "ortho" && Number.isFinite(+fallbackSnapCam.orthoTop)) {
    const zoom = Math.max(1e-6, Number.isFinite(+fallbackSnapCam.orthoZoom) && +fallbackSnapCam.orthoZoom > 0 ? +fallbackSnapCam.orthoZoom : 1);
    return {d, fovH: (2 * Math.abs(+fallbackSnapCam.orthoTop)) / zoom, isOrtho: true, fovDeg: null};
  }
  const rawFovDeg = Number.isFinite(cam?.fov) && cam.fov > 0
    ? cam.fov
    : (Number.isFinite(+fallbackSnapCam?.fov) && +fallbackSnapCam.fov > 0 ? +fallbackSnapCam.fov : 22);
  const fovDeg = Math.min(179, Math.max(1e-3, rawFovDeg));
  return {d, fovH: 2 * d * Math.tan((fovDeg * Math.PI) / 360), isOrtho: false, fovDeg};
}

export function getFieldTexInfo(species, mode, weight = "nH", emisLine = "Ha_6563", estimate = "") {
  if (estimate) {
    const unitTex = "\\mathrm{M}_{\\odot}\\,\\mathrm{yr^{-1}\\,kpc^{-3}}";
    return {math: `${escLatex(estimate)}, $\\log_{10}\\ [${unitTex}]$`, desc: escLatex(estimate), unitTex};
  }
  const integ = mode === "integral", emis = mode === "emission";
  const wStr = String(weight ?? "nH");
  const wTex = wStr === "nH" ? "n_{\\mathrm{H}}" : `n_{\\mathrm{${hasOwn(ION_TEX, wStr) ? ION_TEX[wStr] : escLatex(wStr)}}}`;
  const isVel = ["vlos", "vr", "vphi", "vmag", "sigmalos"].includes(species);
  if (emis && !isVel) {
    const LINE_TEX = {
      Ha_6563: "\\mathrm{H}\\alpha\\ 6563\\,\\mathrm{\\AA}", Lya_1216: "\\mathrm{Ly}\\alpha\\ 1216\\,\\mathrm{\\AA}",
      OII_3727: "[\\mathrm{O\\,II}]\\ 3727/29\\,\\mathrm{\\AA}", OIII_5007: "[\\mathrm{O\\,III}]\\ 5007\\,\\mathrm{\\AA}",
      NII_6583: "[\\mathrm{N\\,II}]\\ 6583\\,\\mathrm{\\AA}", MgII_2798: "\\mathrm{Mg\\,II}\\ 2796/03\\,\\mathrm{\\AA}",
      CIII_977: "\\mathrm{C\\,III}\\ 977\\,\\mathrm{\\AA}", CIV_1548: "\\mathrm{C\\,IV}\\ 1548/51\\,\\mathrm{\\AA}",
      OVI_1032: "\\mathrm{O\\,VI}\\ 1032/38\\,\\mathrm{\\AA}", OVII_21_6: "\\mathrm{O\\,VII}\\ 21.6\\,\\mathrm{\\AA}",
      "OVII_21.6": "\\mathrm{O\\,VII}\\ 21.6\\,\\mathrm{\\AA}", "OVIII_18.97": "\\mathrm{O\\,VIII}\\ 18.97\\,\\mathrm{\\AA}",
      "FeXXV_1.85": "\\mathrm{Fe\\,XXV}\\ 1.85\\,\\mathrm{\\AA}",
    };
    const lt = hasOwn(LINE_TEX, emisLine) ? LINE_TEX[emisLine] : "\\mathrm{H}\\alpha\\ 6563\\,\\mathrm{\\AA}";
    return {
      math: `$${lt}\\ \\log_{10}\\,\\mathrm{SB}\\ [\\mathrm{erg\\,s^{-1}\\,cm^{-2}\\,arcsec^{-2}}]$`,
      desc: `CLOUDY c17.03 $${lt}$ line emission surface brightness $\\log_{10}\\,\\mathrm{SB}$`,
      unitTex: "\\mathrm{erg\\,s^{-1}\\,cm^{-2}\\,arcsec^{-2}}"
    };
  }
  if (species === "nH") {
    return integ
      ? {math: "$\\log_{10} N_{\\mathrm{H}}\\ [\\mathrm{cm^{-2}}]$", desc: "projected hydrogen column density $\\log_{10} N_{\\mathrm{H}}$", unitTex: "\\mathrm{cm^{-2}}"}
      : {math: "$\\log_{10} n_{\\mathrm{H}}\\ [\\mathrm{cm^{-3}}]$", desc: "hydrogen number density $\\log_{10} n_{\\mathrm{H}}$", unitTex: "\\mathrm{cm^{-3}}"};
  }
  if (species === "T") {
    return integ
      ? {math: "$\\log_{10} \\langle T\\rangle_{n_{\\mathrm{H}}}\\ [\\mathrm{K}]$", desc: "$n_{\\mathrm{H}}$-weighted mean temperature $\\log_{10} \\langle T\\rangle$", unitTex: "\\mathrm{K}"}
      : {math: "$\\log_{10} T\\ [\\mathrm{K}]$", desc: "gas temperature $\\log_{10} T$", unitTex: "\\mathrm{K}"};
  }
  if (species === "Z") {
    return integ || emis
      ? {math: `$\\log_{10} \\langle Z\\rangle_{${emis ? "\\mathrm{EM}" : "n_{\\mathrm{H}}"}}\\ [\\mathrm{Z}_{\\odot}]$`, desc: `${emis ? "EM" : "$n_{\\mathrm{H}}$"}-weighted gas metallicity $\\log_{10} \\langle Z\\rangle$`, unitTex: "\\mathrm{Z}_{\\odot}"}
      : {math: "$\\log_{10} Z\\ [\\mathrm{Z}_{\\odot}]$", desc: "gas metallicity $\\log_{10} Z$", unitTex: "\\mathrm{Z}_{\\odot}"};
  }
  const DER_MAP = {
    Pth: ["P_{\\mathrm{th}}/k_{\\mathrm{B}}", "thermal pressure", "\\mathrm{K\\,cm^{-3}}"],
    K: ["K", "adiabatic entropy", "\\mathrm{keV\\,cm^{2}}"],
    EM: ["n_{\\mathrm{H}}^2 T^{1/2}", "bremsstrahlung emission measure", "\\mathrm{cm^{-6}\\,K^{1/2}}"],
    tcool: ["t_{\\mathrm{cool}}", "radiative cooling time", "\\mathrm{Myr}"],
    Mach: ["\\mathcal{M}", "thermal Mach number", ""]
  };
  if (hasOwn(DER_MAP, species)) {
    const [sym, name, u] = DER_MAP[species];
    if (species === "EM" && integ) {
      return {math: "$\\log_{10} \\int n_{\\mathrm{H}}^2 T^{1/2}\\,ds\\ [\\mathrm{cm^{-5}\\,K^{1/2}}]$", desc: "projected bremsstrahlung emission measure", unitTex: "\\mathrm{cm^{-5}\\,K^{1/2}}"};
    }
    const uBr = u ? `\\ [${u}]` : "";
    return integ || emis
      ? {math: `$\\log_{10} \\langle ${sym}\\rangle${uBr}$`, desc: `${emis ? "EM" : "$n_{\\mathrm{H}}$"}-weighted ${name} $\\log_{10} \\langle ${sym}\\rangle$`, unitTex: u}
      : {math: `$\\log_{10} ${sym}${uBr}$`, desc: `${name} $\\log_{10} ${sym}$`, unitTex: u};
  }
  if (hasOwn(ION_TEX, species)) {
    const ion = ION_TEX[species];
    if (emis) {
      return {math: `$\\log_{10} \\int n_{\\mathrm{H}} n_{\\mathrm{${ion}}}\\,ds\\ [\\mathrm{cm^{-5}}]$`, desc: `projected $\\mathrm{${ion}}$ line surface brightness`, unitTex: "\\mathrm{cm^{-5}}"};
    }
    return integ
      ? {math: `$\\log_{10} N_{\\mathrm{${ion}}}\\ [\\mathrm{cm^{-2}}]$`, desc: `projected $\\mathrm{${ion}}$ column density $\\log_{10} N_{\\mathrm{${ion}}}$`, unitTex: "\\mathrm{cm^{-2}}"}
      : {math: `$\\log_{10} n_{\\mathrm{${ion}}}\\ [\\mathrm{cm^{-3}}]$`, desc: `$\\mathrm{${ion}}$ number density $\\log_{10} n_{\\mathrm{${ion}}}$`, unitTex: "\\mathrm{cm^{-3}}"};
  }
  const VEL_MAP = {
    vlos: ["v_{\\mathrm{LOS}}", "line-of-sight velocity"],
    vr: ["v_{r}", "radial velocity"],
    vphi: ["v_{\\phi}", "azimuthal rotation velocity"],
    vmag: ["|v|", "gas velocity magnitude"],
    sigmalos: ["\\sigma_{\\mathrm{LOS}}", "line-of-sight velocity dispersion"]
  };
  if (hasOwn(VEL_MAP, species)) {
    const [sym, name] = VEL_MAP[species];
    if (species === "sigmalos") {
      return {math: `$\\sigma_{\\mathrm{LOS}}\\ [\\mathrm{km\\,s^{-1}}]$`, desc: `${name} ($${wTex}$-weighted)`, unitTex: "\\mathrm{km\\,s^{-1}}"};
    }
    return integ
      ? {math: `$\\langle ${sym}\\rangle_{${wTex}}\\ [\\mathrm{km\\,s^{-1}}]$`, desc: `$${wTex}$-weighted mean ${name} $\\langle ${sym}\\rangle$`, unitTex: "\\mathrm{km\\,s^{-1}}"}
      : {math: `$${sym}\\ [\\mathrm{km\\,s^{-1}}]$`, desc: `${name} $${sym}$ (opacity weighted by $${wTex}$)`, unitTex: "\\mathrm{km\\,s^{-1}}"};
  }
  const spStr = String(species ?? "");
  return {math: `$${escLatex(spStr)}$`, desc: spStr, unitTex: ""};
}

/** The catalogue name of the selected sightline; "custom-ray" is the viewer's own word for having none. */
const namedSightline = snap => (snap.selectedSightline && snap.selectedSightline !== "custom-ray" ? escLatex(snap.selectedSightline) : "");

export function buildLatexCaption(viewer) {
  const v = viewer && typeof viewer === "object" ? viewer : {};
  const m = sceneMeta(v);
  const info = getLegendInfo(v);
  const fTex = getFieldTexInfo(m.species, m.mode, m.snap.weight || "nH", v.emissionLine || m.snap.emissionLine || "Ha_6563", m.estimate);
  const cam = m.snap.camera || {position: [0, 0, 520], target: [0, 0, 0]};
  const {fovH} = v.camera
    ? getCameraViewHeightKpc(v.camera, v.controls?.target ?? cam.target, cam)
    : (typeof v.hVis === "function"
      ? {fovH: 2 * v.hVis()}
      : getCameraViewHeightKpc(null, cam.target, cam));
  const safeFovH = Number.isFinite(fovH) && fovH > 0 ? fovH : 0;
  const fovKpc = +safeFovH.toFixed(1);
  const fovStr = fovKpc < 2 ? `${Math.round(fovKpc * 1000)}\\,\\mathrm{pc}` : `${Math.round(fovKpc)}\\,\\mathrm{kpc}`;
  const starsNote = v.stars ? `, composited with $g, r, i$ asinh stellar light${m.snap.layers?.dust !== false ? ` and 3D ${m.dustLawName} dust attenuation` : ""}` : "";
  const ray = namedSightline(m.snap), sel = ray ? `, with sightline \\texttt{${ray}} highlighted` : "";
  const massTex = (m.logMstar !== null && m.logM200c !== null && Number.isFinite(+m.logMstar) && Number.isFinite(+m.logM200c))
    ? `$\\log_{10}(M_*/\\mathrm{M_\\odot}) = ${(+m.logMstar).toFixed(2)}$, $\\log_{10}(M_{200\\mathrm{c}}/\\mathrm{M_\\odot}) = ${(+m.logM200c).toFixed(2)}$, `
    : "";
  return `\\caption{Three-dimensional ${m.mode === "volume" ? "ray-marched volume rendering" : "projected integral map"} of ${fTex.desc} (${info.lo} to ${info.hi}) across the circumgalactic medium of ${escLatex(m.sim)} (Snap ${escLatex(m.snapshot ?? "")}) ${escLatex(m.nounLower)} ${escLatex(m.galId)} at $z = ${Number(m.z).toFixed(2)}$ (${massTex}${m.R200c ? `$R_{200\\mathrm{c}} = ${Math.round(m.R200c)}\\,\\mathrm{kpc}$, ` : ""}field of view ${fovStr}${starsNote}${sel}).${m.ionNote}}`;
}

export function buildFigureVisualCaption(viewer) {
  const v = viewer && typeof viewer === "object" ? viewer : {};
  const m = sceneMeta(v);
  const info = getLegendInfo(v);
  const fTex = getFieldTexInfo(m.species, m.mode, m.snap.weight || "nH", v.emissionLine || m.snap.emissionLine || "Ha_6563", m.estimate);
  const cam = m.snap.camera || {position: [0, 0, 520], target: [0, 0, 0]};
  const {fovH} = v.camera
    ? getCameraViewHeightKpc(v.camera, v.controls?.target ?? cam.target, cam)
    : (typeof v.hVis === "function"
      ? {fovH: 2 * v.hVis()}
      : getCameraViewHeightKpc(null, cam.target, cam));
  const fovKpc = Number.isFinite(fovH) && fovH > 0 ? fovH : 0;
  const fovStr = fovKpc < 2 ? `${Math.round(fovKpc * 1000)} pc` : `${Math.round(fovKpc)} kpc`;
  const starsNote = v.stars ? `, with $g, r, i$ stellar composite${m.snap.layers?.dust !== false ? ` and 3D dust (${m.dustLawShort})` : ""}` : "";
  const ray = namedSightline(m.snap), sel = ray ? `; selected ray ${ray}` : "";
  const massNote = (m.logMstar !== null && m.logM200c !== null && Number.isFinite(+m.logMstar) && Number.isFinite(+m.logM200c))
    ? `, $\\log_{10}(M_{*}/\\mathrm{M}_{\\odot}) = ${(+m.logMstar).toFixed(2)}$, $\\log_{10}(M_{200\\mathrm{c}}/\\mathrm{M}_{\\odot}) = ${(+m.logM200c).toFixed(2)}$`
    : "";
  return `Figure: ${escLatex(m.sim)} (Snap ${escLatex(m.snapshot ?? "")}) ${escLatex(m.nounLower)} ${escLatex(m.galId)} ($z = ${Number(m.z).toFixed(2)}$${massNote}${m.R200c ? `, $R_{200\\mathrm{c}} = ${Math.round(m.R200c)}$ kpc` : ""}). ${m.mode === "volume" ? "Ray-marched 3D volume render" : "Projected 3D map"} of ${fTex.math} over [${info.lo}, ${info.hi}] across a ${fovStr} field of view${starsNote}${sel}.${m.ionNote}`;
}

export function buildLatexFigureBlock(viewer, pdfFilename) {
  const m = sceneMeta(viewer);
  const fn = String(pdfFilename || buildFilename(viewer, null, null, "pdf")).replace(/[\r\n{}]/g, "");
  const cap = buildLatexCaption(viewer);
  const cleanGal = String(m.galId).replace(/[^a-zA-Z0-9_-]/g, "") || "galaxy";
  return [
    "\\begin{figure}",
    "  \\centering",
    `  \\includegraphics[width=\\columnwidth]{${fn}}`,
    `  ${cap}`,
    `  \\label{fig:${m.prefix}_${cleanGal}_${m.species}_${m.mode}}`,
    "\\end{figure}"
  ].join("\n");
}

/* ---- Colorbar & physical scale calculation ---- */
export function getLegendInfo(viewer) {
  const v = viewer && typeof viewer === "object" ? viewer : {};
  const snap = (typeof v.getSceneSnapshot === "function" ? v.getSceneSnapshot() : null) || {};
  const species = v.species || snap.species || "nH";
  const mode = v.mode || snap.mode || "integral";
  const weight = v.weightBound || v.weight || snap.weight || "nH";
  const legEl = v.el?.querySelector?.(".v3d-leg");
  const domTitle = legEl?.querySelector?.(".ttl")?.textContent?.trim();
  const tr = snap.transfer || {lo: 13.5, hi: 21.5, cmap: "tng_dusk"};
  let lo = Number.isFinite(+tr.lo) ? +tr.lo : 13.5;
  let hi = Number.isFinite(+tr.hi) ? +tr.hi : 21.5;
  const cmap = tr.cmap || "tng_dusk";

  // Build 128 RGB stops [r, g, b] for smooth vertical publication colorbar
  const N_STOPS = 128;
  const stops = [];
  const tfOn = typeof v.tfOn === "function" && v.tfOn();
  const tfSt = tfOn && typeof v.tfState === "function" ? v.tfState() : null;
  let usedTf = false;
  if (
    tfSt &&
    Array.isArray(tfSt.win) &&
    tfSt.win.length === 2 &&
    Number.isFinite(+tfSt.win[0]) &&
    Number.isFinite(+tfSt.win[1])
  ) {
    lo = +tfSt.win[0];
    hi = +tfSt.win[1];
    const b = buildTF(tfSt, lut(cmap), tfSt.win);
    if (b && b.length >= TF_W * TF_H * 4) {
      usedTf = true;
      const row = b.slice(0, TF_W * 4);
      if (tfSt.twoD) {
        for (let i = 0; i < TF_W; i++) {
          for (let j = 1; j < TF_H; j++) {
            const o = 4 * (j * TF_W + i);
            if (b[o + 3] > row[4 * i + 3]) row.set(b.subarray(o, o + 4), 4 * i);
          }
        }
      }
      for (let i = 0; i < N_STOPS; i++) {
        const idx = 4 * Math.round((i / (N_STOPS - 1)) * (TF_W - 1));
        const a = row[idx + 3] / 255;
        const mix = (c, bg) => Math.round(bg + (c - bg) * Math.min(1, 1.6 * a));
        stops.push([mix(row[idx], 5), mix(row[idx + 1], 7), mix(row[idx + 2], 11)]);
      }
    }
  }
  if (!usedTf) {
    const L = lut(cmap, N_STOPS);
    for (let i = 0; i < N_STOPS; i++) {
      stops.push([L[4 * i], L[4 * i + 1], L[4 * i + 2]]);
    }
  }

  // Generate major & minor ticks for the vertical colorbar
  const span = Math.max(1e-6, hi - lo);
  const isVel = ["vlos", "vr", "vphi", "vmag", "sigmalos"].includes(species);
  let step = isVel
    ? ([10, 20, 25, 50, 100, 200, 250, 500, 1000].find(x => span / x <= 5.5) || 500)
    : (span > 6 ? 2 : span > 2.5 ? 1 : span > 1.2 ? 0.5 : span > 0.5 ? 0.2 : 0.1);
  if (span / step > 12) {
    step = Math.pow(10, Math.ceil(Math.log10(span / 6)));
  }
  const minorStep = step / (step === 2 || step === 0.2 || step === 20 || step === 200 ? 4 : 5);
  const ticks = [];
  if (hi >= lo && Number.isFinite(step) && step > 0) {
    for (let val = Math.ceil(lo / step - 1e-9) * step, guard = 0; val <= hi + 1e-9 && guard < 64; val += step, guard++) {
      const frac = Math.max(0, Math.min(1, (val - lo) / span));
      const label = isVel
        ? ((val < -1e-9 ? "$-$" : val > 1e-9 && lo < 0 ? "$+$" : "") + Math.round(Math.abs(val)))
        : ((val < -1e-9 ? "$-$" : "") + Math.abs(+val.toFixed(1)));
      const plainLabel = label.replace(/\$/g, "");
      ticks.push({v: +val.toFixed(2), frac, label: plainLabel, mathLabel: label});
    }
  }
  const minorTicks = [];
  if (hi >= lo && Number.isFinite(minorStep) && minorStep > 0) {
    for (let val = Math.ceil(lo / minorStep - 1e-9) * minorStep, guard = 0; val <= hi + 1e-9 && guard < 256; val += minorStep, guard++) {
      const frac = Math.max(0, Math.min(1, (val - lo) / span));
      minorTicks.push({v: +val.toFixed(3), frac});
    }
  }

  const fTex = getFieldTexInfo(species, mode, weight, v.emissionLine || snap.emissionLine || "Ha_6563", sceneMeta(v).estimate);
  const titlePlain = domTitle || (isVel
    ? `${species} [km/s] (${mode})`
    : `log10 ${species} [${mode === "integral" ? "cm^-2" : "cm^-3"}]`);
  return {titlePlain, titleMath: fTex.math, lo: +lo.toFixed(2), hi: +hi.toFixed(2), cmap, stops, ticks, minorTicks, isVel};
}

export function getScaleInfo(viewer, widthPx, heightPx) {
  const cam = viewer?.camera;
  const tgt = viewer?.controls?.target || {x: 0, y: 0, z: 0};
  const {d, fovH: rawFovH} = getCameraViewHeightKpc(cam, tgt);
  const wPx = Number.isFinite(+widthPx) && +widthPx > 0 ? +widthPx : 600;
  const hPx = Number.isFinite(+heightPx) && +heightPx > 0 ? +heightPx : 600;
  const fovH = Math.max(1e-12, Number.isFinite(rawFovH) && rawFovH > 0 ? rawFovH : 1e-12);
  const aspect = wPx / hPx;
  const fovW = fovH * aspect;
  const pxPerKpc = hPx / fovH;
  const minBarPx = hPx * 0.12;
  const candidates = [
    5e-9, 1e-8, 2e-8, 5e-8, 1e-7, 2e-7, 5e-7,
    1e-6, 2e-6, 5e-6, 1e-5, 2e-5, 5e-5,
    1e-4, 2e-4, 5e-4, 1e-3, 2e-3, 5e-3,
    0.01, 0.02, 0.05, 0.1, 0.2, 0.5,
    1, 2, 5, 10, 20, 25, 50, 100, 200, 500,
    1000, 2000, 5000, 10000, 20000, 25000, 50000, 100000, 200000, 500000
  ];
  const barKpc = candidates.find(val => val * pxPerKpc >= minBarPx) || 10000;
  const barPx = barKpc * pxPerKpc;
  const label = barKpc >= 1000
    ? `${+(barKpc / 1000).toPrecision(4)} Mpc`
    : barKpc >= 1
      ? `${+barKpc.toPrecision(4)} kpc`
      : barKpc >= 5e-5
        ? `${+(barKpc * 1000).toPrecision(4)} pc`
        : `${Math.round(barKpc * 206264806.247)} AU`;

  // Compute physical frame major and minor ticks along [-fovW/2, +fovW/2] and [-fovH/2, +fovH/2]
  let tickStep = candidates.find(s => fovW / s <= 6.5) || 10000;
  if (fovW / tickStep > 20) {
    tickStep = Math.pow(10, Math.ceil(Math.log10(fovW / 6)));
  }
  const minorStep = tickStep / (String(tickStep).startsWith("2") ? 4 : 5);
  const useAu = tickStep < 5e-5;
  const usePc = !useAu && tickStep < 1;
  const useMpc = !useAu && !usePc && tickStep >= 1000;
  const unitLabel = useAu ? "AU" : usePc ? "pc" : useMpc ? "Mpc" : "kpc";
  const unitMult = useAu ? 206264806.247 : usePc ? 1000 : useMpc ? 0.001 : 1;
  const xTicks = [], yTicks = [], xMinor = [], yMinor = [];
  const halfW = fovW / 2, halfH = fovH / 2;

  for (let val0 = Math.ceil(-halfW / tickStep - 1e-9) * tickStep, guard = 0; val0 <= halfW + 1e-12 && guard < 64; val0 += tickStep, guard++) {
    const val = Math.abs(val0) < 1e-12 ? 0 : val0;
    const frac = (val + halfW) / fovW;
    if (frac >= 0.03 && frac <= 0.97) {
      const num = useAu ? Math.round(Math.abs(val) * unitMult) : +(Math.abs(val) * unitMult).toPrecision(4);
      const sign = val < -1e-12 ? "-" : "";
      xTicks.push({kpc: val, frac, label: `${sign}${num}`, mathLabel: val < -1e-12 ? `$-$${num}` : `${num}`});
    }
  }
  for (let val0 = Math.ceil(-halfW / minorStep - 1e-9) * minorStep, guard = 0; val0 <= halfW + 1e-12 && guard < 256; val0 += minorStep, guard++) {
    const frac = (val0 + halfW) / fovW;
    if (frac >= 0.01 && frac <= 0.99) xMinor.push({frac});
  }
  for (let val0 = Math.ceil(-halfH / tickStep - 1e-9) * tickStep, guard = 0; val0 <= halfH + 1e-12 && guard < 64; val0 += tickStep, guard++) {
    const val = Math.abs(val0) < 1e-12 ? 0 : val0;
    const frac = (halfH - val) / fovH; // top = +halfH, bottom = -halfH
    if (frac >= 0.03 && frac <= 0.97) {
      const num = useAu ? Math.round(Math.abs(val) * unitMult) : +(Math.abs(val) * unitMult).toPrecision(4);
      const sign = val < -1e-12 ? "-" : "";
      yTicks.push({kpc: val, frac, label: `${sign}${num}`, mathLabel: val < -1e-12 ? `$-$${num}` : `${num}`});
    }
  }
  for (let val0 = Math.ceil(-halfH / minorStep - 1e-9) * minorStep, guard = 0; val0 <= halfH + 1e-12 && guard < 256; val0 += minorStep, guard++) {
    const frac = (halfH - val0) / fovH;
    if (frac >= 0.01 && frac <= 0.99) yMinor.push({frac});
  }
  return {d, fovW, fovH, pxPerKpc, barKpc, barPx, label, tickStep, minorStep, unitLabel, xTicks, yTicks, xMinor, yMinor};
}

/* ---- 3D -> 2D projection helper for SVG / PDF / HTML overlays ---- */
export function projectVisibleSightlines(viewer, width, height) {
  const T = viewer?.THREE;
  const cam = viewer?.camera;
  const app = viewer?.app || (typeof window !== "undefined" ? window.tngApp : null);
  const w = Number(width), h = Number(height);
  if (!T || !cam || !app || typeof app.entries !== "function" || !Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) {
    return [];
  }

  const isOrtho = isOrthoCamera(cam);
  const oldAspect = cam.aspect;
  const oldLeft = cam.left;
  const oldRight = cam.right;
  const targetAspect = w / h;

  try {
    if (isOrtho) {
      const oHalf = Math.abs((cam.top ?? 100) - (cam.bottom ?? -100)) * 0.5 || 100;
      cam.left = -oHalf * targetAspect;
      cam.right = oHalf * targetAspect;
    } else {
      cam.aspect = targetAspect;
    }
    cam.updateMatrixWorld?.(true);
    cam.updateProjectionMatrix?.();

    const snap = (typeof viewer.getSceneSnapshot === "function" ? viewer.getSceneSnapshot() : null) || {};
    const linesMode = snap.linesMode || "selected";
    const selId = snap.selectedSightline || app.getState?.()?.id || null;
    if (linesMode === "none") return [];

    const all = app.entries() || [];
    if (!Array.isArray(all)) return [];
    const finiteVec3 = a => Array.isArray(a) && a.length === 3 && Number.isFinite(+a[0]) && Number.isFinite(+a[1]) && Number.isFinite(+a[2]);
    const hasEnds = e => !!e && finiteVec3(e.p0) && finiteVec3(e.p1);
    const filtered = all.filter(hasEnds).filter(e =>
      linesMode === "all" ||
      (linesMode === "showcase" && (e.star || +e.n_showcase_ions >= 1 || e.source === "generated")) ||
      (linesMode === "selected" && e.id === selId)
    );

    const v0 = new T.Vector3();
    const v1 = new T.Vector3();
    const zNear = -Math.max(cam.near || 1e-4, 1e-4);
    const clipAndProject = (p0, p1) => {
      v0.set(+p0[0], +p0[1], +p0[2]).applyMatrix4(cam.matrixWorldInverse);
      v1.set(+p1[0], +p1[1], +p1[2]).applyMatrix4(cam.matrixWorldInverse);
      if (!isOrtho) {
        if (v0.z > zNear && v1.z > zNear) return null;
        const dz = v1.z - v0.z;
        if (v0.z > zNear) {
          if (Math.abs(dz) < 1e-12) return null;
          v0.lerp(v1, (zNear - v0.z) / dz);
        } else if (v1.z > zNear) {
          if (Math.abs(dz) < 1e-12) return null;
          v1.lerp(v0, (zNear - v1.z) / -dz);
        }
      }
      v0.applyMatrix4(cam.projectionMatrix);
      v1.applyMatrix4(cam.projectionMatrix);
      const ax = ((v0.x + 1) / 2) * w, ay = ((1 - v0.y) / 2) * h;
      const bx = ((v1.x + 1) / 2) * w, by = ((1 - v1.y) / 2) * h;
      if (!Number.isFinite(ax) || !Number.isFinite(ay) || !Number.isFinite(bx) || !Number.isFinite(by)) return null;
      return [[ax, ay], [bx, by]];
    };

    const out = [];
    for (const e of filtered) {
      const seg = clipAndProject(e.p0, e.p1);
      if (!seg) continue;
      const [a, b] = seg;
      const kind = e.orientation === "custom" || e.kind === "endpoints" ? "custom" : e.source === "generated" ? "generated" : "library";
      const color = e.id === selId ? "#e9eef4" : kind === "custom" ? "#f39a5c" : kind === "generated" ? "#7db2f0" : "#8d97a6";
      out.push({
        id: e.id,
        selected: e.id === selId,
        kind,
        color,
        x1: +a[0].toFixed(2),
        y1: +a[1].toFixed(2),
        x2: +b[0].toFixed(2),
        y2: +b[1].toFixed(2),
        b_kpc: e.b_kpc ?? null,
        orientation: e.orientation || kind,
        azimuth_deg: e.azimuth_deg ?? null,
        logN: e.logN || {}
      });
    }
    out.sort((a, b) => (a.selected ? 1 : 0) - (b.selected ? 1 : 0));
    return out;
  } finally {
    if (isOrtho) {
      cam.left = oldLeft;
      cam.right = oldRight;
    } else {
      cam.aspect = oldAspect;
    }
    cam.updateProjectionMatrix?.();
  }
}

/* ---- Composite active WebGPU / Astro-3DGS overlays aspect-preservingly ---- */
function compositeActiveStageOverlays(targetCanvas, viewer) {
  if (!targetCanvas || targetCanvas.width <= 0 || targetCanvas.height <= 0 || typeof targetCanvas.getContext !== "function") return targetCanvas;
  const stageEl = viewer?.el?.closest?.("#v3d-stage") || viewer?.el?.parentElement || null;
  if (!stageEl || typeof stageEl.querySelector !== "function") return targetCanvas;
  const candidates = [];
  const wgpu = stageEl.querySelector("#v3d-webgpu-canvas");
  if (wgpu && !wgpu.hidden && wgpu.style?.display !== "none" && Number(wgpu.width) > 0 && Number(wgpu.height) > 0) {
    const op = Number.parseFloat(wgpu.style?.opacity || "");
    candidates.push({
      el: wgpu,
      blend: wgpu.style?.mixBlendMode || "screen",
      alpha: Number.isFinite(op) ? Math.max(0, Math.min(1, op)) : 0.42,
    });
  }
  const splat = stageEl.querySelector("#v3d-astro-splat-canvas");
  if (
    splat &&
    !splat.hidden &&
    splat.style?.display !== "none" &&
    splat.dataset?.splatActive !== "false" &&
    Number(splat.width) > 0 &&
    Number(splat.height) > 0
  ) {
    const op = Number.parseFloat(splat.style?.opacity || "");
    candidates.push({
      el: splat,
      blend: splat.style?.mixBlendMode || "",
      alpha: Number.isFinite(op) ? Math.max(0, Math.min(1, op)) : 1.0,
    });
  }
  if (candidates.length === 0) return targetCanvas;
  const ctx = targetCanvas.getContext("2d");
  if (!ctx) return targetCanvas;
  const dstW = targetCanvas.width, dstH = targetCanvas.height;
  const dstAspect = dstW / Math.max(1, dstH);
  for (const item of candidates) {
    const src = item.el;
    const srcW = Number(src.width), srcH = Number(src.height);
    const srcAspect = srcW / Math.max(1, srcH);
    try {
      ctx.save();
      if (item.blend && item.blend !== "normal") ctx.globalCompositeOperation = item.blend;
      ctx.globalAlpha = item.alpha;
      if (Math.abs(srcAspect - dstAspect) < 1e-3) {
        ctx.drawImage(src, 0, 0, dstW, dstH);
      } else if (srcAspect > dstAspect) {
        // Wider source: match vertical FOV and center-crop horizontally
        const cropW = srcH * dstAspect;
        const sx = (srcW - cropW) * 0.5;
        ctx.drawImage(src, sx, 0, cropW, srcH, 0, 0, dstW, dstH);
      } else {
        // Taller source: match vertical FOV and center-place horizontally
        const drawW = dstH * srcAspect;
        const dx = (dstW - drawW) * 0.5;
        ctx.drawImage(src, 0, 0, srcW, srcH, dx, 0, drawW, dstH);
      }
      ctx.restore();
    } catch { /* ignore unready overlay */ }
  }
  return targetCanvas;
}

/* ---- Exact 8-frame Sub-Pixel Accumulated High-DPI Renderer ---- */
export async function renderHighDPI(viewer, opts = {}) {
  const o = opts && typeof opts === "object" ? opts : {};
  const v = viewer && typeof viewer === "object" ? viewer : {};
  const rawScale = Number(o.scale);
  const scale = Number.isFinite(rawScale) && rawScale > 0 ? rawScale : 2;
  const maxDim = scale >= 4 ? 2400 : scale >= 2 ? 1600 : 1024;
  const rawBaseW = Number(v.el?.clientWidth || v.canvas?.clientWidth);
  const rawBaseH = Number(v.el?.clientHeight || v.canvas?.clientHeight);
  const baseW = Number.isFinite(rawBaseW) && rawBaseW > 0 ? rawBaseW : 680;
  const baseH = Number.isFinite(rawBaseH) && rawBaseH > 0 ? rawBaseH : 680;
  const explicitAspect = Number.isFinite(+o.aspect) && +o.aspect > 0 ? +o.aspect : null;
  const aspect = explicitAspect ?? (baseW / Math.max(1, baseH));
  let W, H;
  if (explicitAspect !== null) {
    const baseDim = Math.max(baseW, baseH);
    if (aspect >= 1) { H = Math.round(baseDim * scale); W = Math.max(1, Math.round(H * aspect)); }
    else { W = Math.round(baseDim * scale); H = Math.max(1, Math.round(W / aspect)); }
  } else {
    W = Math.max(1, Math.round(baseW * scale));
    H = Math.max(1, Math.round(baseH * scale));
  }
  if (Math.max(W, H) > maxDim) {
    if (W >= H) { W = maxDim; H = Math.max(1, Math.round(maxDim / aspect)); }
    else { H = maxDim; W = Math.max(1, Math.round(maxDim * aspect)); }
  }

  const transparent = o.background === "transparent";
  const includeSceneLines = o.sceneLines !== false;
  const backdrop = getStageBackdrop(v, null);

  if (typeof document === "undefined") {
    throw new Error("Document is unavailable for high-DPI canvas export");
  }

  const T = v.THREE;
  const renderer = v.renderer;
  const U = v.uniforms;
  const hasUniforms = Boolean(U && U.uPxAng && U.uSpv && U.uExact && U.uSub?.value && U.uAccW && U.uBg?.value?.clone);
  if (!T || !renderer || !hasUniforms || !v.volScene || !v.camera) {
    const cv = document.createElement("canvas");
    cv.width = W; cv.height = H;
    const ctx = cv.getContext?.("2d");
    if (!ctx) return {canvas: cv, width: W, height: H, scale};
    if (!transparent) { ctx.fillStyle = backdrop.hex; ctx.fillRect(0, 0, W, H); }
    if (v.canvas) {
      try {
        const srcW = Number(v.canvas.width) > 0 ? Number(v.canvas.width) : W;
        const srcH = Number(v.canvas.height) > 0 ? Number(v.canvas.height) : H;
        const srcAspect = srcW / Math.max(1, srcH);
        if (Math.abs(srcAspect - aspect) < 1e-3) {
          ctx.drawImage(v.canvas, 0, 0, W, H);
        } else if (srcAspect > aspect) {
          const cropW = srcH * aspect;
          ctx.drawImage(v.canvas, (srcW - cropW) * 0.5, 0, cropW, srcH, 0, 0, W, H);
        } else {
          const drawW = H * srcAspect;
          ctx.drawImage(v.canvas, 0, 0, srcW, srcH, (W - drawW) * 0.5, 0, drawW, H);
        }
      } catch { /* ignore */ }
    }
    const postCv = typeof v.compositePostFxToCanvas === "function" ? v.compositePostFxToCanvas(cv) : cv;
    const finalCv = compositeActiveStageOverlays(postCv, v);
    return {canvas: finalCv, width: W, height: H, scale};
  }

  if (typeof v.drawNow === "function") v.drawNow();

  const cam = v.camera;
  const isOrtho = isOrthoCamera(cam);
  const oldAspect = cam.aspect;
  const oldLeft = cam.left;
  const oldRight = cam.right;
  const oldPxAng = U.uPxAng.value;
  const oldSpv = U.uSpv.value;
  const oldExact = U.uExact.value;
  const oldSubX = U.uSub.value.x, oldSubY = U.uSub.value.y;
  const oldAccW = U.uAccW.value;
  const oldFrame = U.uFrame ? U.uFrame.value : undefined;
  const oldBg = U.uBg.value.clone();
  const activeBackdrop = getStageBackdrop(v, oldBg);
  const prevTarget = renderer.getRenderTarget();
  const prevAutoClear = renderer.autoClear;
  const prevClearColor = typeof renderer.getClearColor === "function" && T.Color
    ? renderer.getClearColor(new T.Color())
    : null;
  const prevClearAlpha = typeof renderer.getClearAlpha === "function" ? renderer.getClearAlpha() : 1;

  const accType = renderer.extensions?.has?.("EXT_color_buffer_float") || renderer.extensions?.has?.("EXT_color_buffer_half_float")
    ? T.HalfFloatType : T.UnsignedByteType;
  const rtOpts = {type: accType, format: T.RGBAFormat, depthBuffer: false, stencilBuffer: false, minFilter: T.NearestFilter, magFilter: T.NearestFilter, generateMipmaps: false};

  const render8Pass = bgVec => {
    let rt = null;
    let readRT = null;
    let blitMt = null;
    let quadGeom = null;
    let quad = null;
    let useViewerBlit = false;
    let prevBlitTex = null;
    let prevBlitTexelX;
    let prevBlitTexelY;

    try {
      rt = new T.WebGLRenderTarget(W, H, rtOpts);
      readRT = new T.WebGLRenderTarget(W, H, {type: T.UnsignedByteType, format: T.RGBAFormat, depthBuffer: true, stencilBuffer: false});
      const blitSc = new T.Scene(), blitCm = new T.OrthographicCamera(-1, 1, 1, -1, 0, 1);
      const viewerBlitMat = v.blitMat || (typeof v.getBlitMaterial === "function" ? v.getBlitMaterial() : null);
      useViewerBlit = Boolean(viewerBlitMat && viewerBlitMat.uniforms?.uTex);
      blitMt = useViewerBlit
        ? viewerBlitMat
        : new T.ShaderMaterial({
            uniforms: {uTex: {value: rt.texture}},
            depthTest: false, depthWrite: false,
            vertexShader: `out vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`,
            fragmentShader: `uniform sampler2D uTex; in vec2 vUv; out vec4 o; void main() { o = vec4(texture(uTex, vUv).rgb, 1.0); }`,
            glslVersion: T.GLSL3
          });
      prevBlitTex = useViewerBlit ? blitMt.uniforms.uTex.value : null;
      prevBlitTexelX = useViewerBlit ? blitMt.uniforms.uTexel?.value?.x : undefined;
      prevBlitTexelY = useViewerBlit ? blitMt.uniforms.uTexel?.value?.y : undefined;
      quadGeom = new T.PlaneGeometry(2, 2);
      quad = new T.Mesh(quadGeom, blitMt);
      blitSc.add(quad);

      U.uBg.value.set(bgVec[0], bgVec[1], bgVec[2]);
      U.uExact.value = 1;
      const {fovH} = getCameraViewHeightKpc(cam, v.controls?.target || new T.Vector3());
      const hVis = fovH * 0.5;
      U.uSpv.value = hVis < 30 ? 2.0 : 1.0;
      U.uPxAng.value = isOrtho
        ? fovH / Math.max(H, 1)
        : (2 * Math.tan(((Number.isFinite(cam.fov) ? Math.min(179, Math.max(1e-3, cam.fov)) : 22) * Math.PI) / 360)) / Math.max(H, 1);

      renderer.setRenderTarget(rt);
      renderer.setClearColor(new T.Color(bgVec[0], bgVec[1], bgVec[2]), 1);
      renderer.clear(true, false, false);
      renderer.autoClear = false;
      for (let k = 0; k < ACC_N; k++) {
        const [sx, sy] = SUB[k];
        U.uSub.value.set((2 * sx) / W, (2 * sy) / H);
        U.uAccW.value = 1 / (k + 1);
        if (U.uFrame) U.uFrame.value = (k + 1) % 1024;
        renderer.render(v.volScene, cam);
      }

      if (useViewerBlit) {
        blitMt.uniforms.uTex.value = rt.texture;
        if (blitMt.uniforms.uTexel?.value?.set) {
          blitMt.uniforms.uTexel.value.set(1 / Math.max(1, W), 1 / Math.max(1, H));
        }
      }
      renderer.setRenderTarget(readRT);
      renderer.autoClear = true;
      renderer.render(blitSc, blitCm);

      if (includeSceneLines && v.scene) {
        const guidesWas = v.scene.children[0]?.visible;
        const linesWas = v.scene.children[1]?.visible;
        const selWas = v.scene.children[2]?.visible;
        if (o.guides === false && v.scene.children[0]) v.scene.children[0].visible = false;
        if (o.sightlines === false) {
          if (v.scene.children[1]) v.scene.children[1].visible = false;
          if (v.scene.children[2]) v.scene.children[2].visible = false;
        }
        try {
          renderer.autoClear = false;
          renderer.clearDepth?.();
          renderer.render(v.scene, cam);
        } finally {
          if (v.scene.children[0] && guidesWas !== undefined) v.scene.children[0].visible = guidesWas;
          if (v.scene.children[1] && linesWas !== undefined) v.scene.children[1].visible = linesWas;
          if (v.scene.children[2] && selWas !== undefined) v.scene.children[2].visible = selWas;
        }
      }

      const pixels = new Uint8Array(W * H * 4);
      renderer.readRenderTargetPixels(readRT, 0, 0, W, H, pixels);
      return pixels;
    } finally {
      if (useViewerBlit && blitMt?.uniforms?.uTex) {
        blitMt.uniforms.uTex.value = prevBlitTex;
        if (blitMt.uniforms.uTexel?.value?.set && prevBlitTexelX !== undefined && prevBlitTexelY !== undefined) {
          blitMt.uniforms.uTexel.value.set(prevBlitTexelX, prevBlitTexelY);
        }
      } else {
        blitMt?.dispose?.();
      }
      (quad?.geometry ?? quadGeom)?.dispose?.();
      readRT?.dispose?.();
      rt?.dispose?.();
    }
  };

  let outPixels;
  try {
    if (isOrtho) {
      const oHalf = Math.abs((cam.top ?? 100) - (cam.bottom ?? -100)) * 0.5 || 100;
      cam.left = -oHalf * (W / H);
      cam.right = oHalf * (W / H);
    } else {
      cam.aspect = W / H;
    }
    cam.updateProjectionMatrix();

    if (!transparent) {
      outPixels = render8Pass(activeBackdrop.vec);
    } else {
      const pxBlack = render8Pass([0, 0, 0]);
      const pxWhite = render8Pass([1, 1, 1]);
      const viewerBlitMat = v.blitMat || (typeof v.getBlitMaterial === "function" ? v.getBlitMaterial() : null);
      const evalBlitScalar = (x) => {
        const u = viewerBlitMat?.uniforms;
        if (!u) return x;
        let c = x * (Number.isFinite(+u.uExposure?.value) ? +u.uExposure.value : 1);
        const tm = u.uToneMode?.value ?? 0;
        if (tm === 2) c = Math.max(0, Math.min(1, (c * (2.51 * c + 0.03)) / (c * (2.43 * c + 0.59) + 0.14)));
        else if (tm === 1) c = c / (1 + c);
        c = (c - 0.5) * (Number.isFinite(+u.uContrast?.value) ? +u.uContrast.value : 1) + 0.5;
        return Math.max(0, Math.min(1, c));
      };
      const bgB = evalBlitScalar(0);
      const bgW = evalBlitScalar(1);
      const bgSpan = Math.max(1e-3, bgW - bgB);
      outPixels = new Uint8Array(W * H * 4);
      for (let i = 0; i < pxBlack.length; i += 4) {
        const rb = pxBlack[i] / 255, gb = pxBlack[i + 1] / 255, bb = pxBlack[i + 2] / 255;
        const rw = pxWhite[i] / 255, gw = pxWhite[i + 1] / 255, bw = pxWhite[i + 2] / 255;
        const trans = Math.max(0, Math.min(1, (((rw - rb) + (gw - gb) + (bw - bb)) / 3) / bgSpan));
        const alpha = Math.max(0, Math.min(1, 1 - trans));
        const lum = Math.max(rb, gb, bb);
        const aFinal = Math.max(alpha, lum);
        if (aFinal <= 1e-3) {
          outPixels[i] = outPixels[i + 1] = outPixels[i + 2] = outPixels[i + 3] = 0;
        } else {
          outPixels[i] = Math.min(255, Math.round((rb / aFinal) * 255));
          outPixels[i + 1] = Math.min(255, Math.round((gb / aFinal) * 255));
          outPixels[i + 2] = Math.min(255, Math.round((bb / aFinal) * 255));
          outPixels[i + 3] = Math.min(255, Math.round(aFinal * 255));
        }
      }
    }
  } finally {
    if (isOrtho) {
      cam.left = oldLeft;
      cam.right = oldRight;
    } else {
      cam.aspect = oldAspect;
    }
    cam.updateProjectionMatrix();
    U.uPxAng.value = oldPxAng;
    U.uSpv.value = oldSpv;
    U.uExact.value = oldExact;
    U.uSub.value.set(oldSubX, oldSubY);
    U.uAccW.value = oldAccW;
    if (U.uFrame && oldFrame !== undefined) U.uFrame.value = oldFrame;
    U.uBg.value.copy(oldBg);
    renderer.setRenderTarget(prevTarget);
    renderer.autoClear = prevAutoClear;
    if (prevClearColor && typeof renderer.setClearColor === "function") {
      renderer.setClearColor(prevClearColor, prevClearAlpha);
    } else {
      renderer.setClearColor(oldBg, 1);
    }
    if (typeof v.drawNow === "function") v.drawNow();
  }

  const cv = document.createElement("canvas");
  cv.width = W;
  cv.height = H;
  const ctx = cv.getContext?.("2d");
  if (!ctx) return {canvas: cv, width: W, height: H, scale};
  const imgData = ctx.createImageData(W, H);
  const dst = imgData.data;
  const rowBytes = W * 4;
  for (let y = 0; y < H; y++) {
    const srcOff = (H - 1 - y) * rowBytes;
    const dstOff = y * rowBytes;
    dst.set(outPixels.subarray(srcOff, srcOff + rowBytes), dstOff);
  }
  ctx.putImageData(imgData, 0, 0);
  const postCv = typeof v.compositePostFxToCanvas === "function" ? v.compositePostFxToCanvas(cv) : cv;
  const finalCv = compositeActiveStageOverlays(postCv, v);
  return {canvas: finalCv, width: W, height: H, scale};
}

/* ---- Publication Figure Layout Geometry (72 pt/inch base, scaled to target DPI) ----
   Follows pubplot.py (ApJ / MNRAS single/onehalf/double-column figure standards):
   - Total width: 540.0 pt (7.50 in at 72 pt/in; 3000 px at 400 dpi)
   - Square 3D plot panel: 356 x 356 pt at left margin fx = 68 pt (centered visual composite)
   - Full-height vertical colorbar on the right: cbX = 438 pt, cbW = 15 pt, cbH = 356 pt
   - Larger, bold publication Computer Modern typography (12.2 pt axis & colorbar titles, 10.5 pt tick labels,
     11.4 / 10.2 pt two-line galaxy properties header, 9.8 pt centered figure caption)
   - Boxed axes with 4-sided inward major (5.5 pt) and minor (2.8 pt) ticks on both the 3D panel and vertical colorbar
*/
export function getPubLayout(viewer, opts = {}) {
  const PW = 540.0; // 7.50 inches * 72 pt/in (3000 px wide at 400 dpi)
  const fx = 68, fw = 356, fh = 356;
  const topPad = opts.stamp !== false ? 44 : 16;
  const xAxisSpace = 44;
  // Without a caption the ion model line still goes under the figure.
  const capText = opts.caption === false ? sceneMeta(viewer).ionNote.trim() : buildFigureVisualCaption(viewer);
  const capLines = capText ? wrapCMText(capText, 9.8, 464) : [];
  const capSpace = capLines.length ? (capLines.length * 14.0 + 16) : 0;
  const PH = +(topPad + fh + xAxisSpace + capSpace).toFixed(1);
  // In top-down coordinates (Canvas / SVG): frame top is fyTop = topPad
  const fyTop = topPad;
  // In bottom-up coordinates (PDF): frame bottom is fyPdf = xAxisSpace + capSpace
  const fyPdf = +(xAxisSpace + capSpace).toFixed(1);
  const cbX = fx + fw + 14, cbW = 15;
  const centerX = +(PW / 2).toFixed(1);
  return {PW, PH, fx, fw, fh, fyTop, fyPdf, cbX, cbW, centerX, capLines, xAxisSpace, capSpace};
}

/* ---- 1. exportPNG: 400 DPI Publication PNG Figure (or clean stage-only PNG when opts.rawStage) ---- */
export async function exportPNG(viewer, opts = {}) {
  const o = opts && typeof opts === "object" ? opts : {};
  const L = getPubLayout(viewer, o);
  const volRender = await renderHighDPI(viewer, {aspect: L.fw / L.fh, ...o});
  const rawDpi = Number(o.dpi);
  const dpi = Number.isFinite(rawDpi) && rawDpi > 0 ? rawDpi : 400;
  const scaleFactor = dpi / 72; // 400 / 72 = 5.5556 px per pt
  const W = Math.max(1, Math.round(L.PW * scaleFactor));
  const H = Math.max(1, Math.round(L.PH * scaleFactor));

  const figCanvas = document.createElement("canvas");
  figCanvas.width = W;
  figCanvas.height = H;
  const ctx = figCanvas.getContext?.("2d");
  if (!ctx) throw new Error("2D canvas context unavailable for PNG export");

  const darkTheme = o.background === "dark";
  const transparent = o.background === "transparent";
  const pageBg = darkTheme ? BG_HEX : "#ffffff";
  const ink = darkTheme ? "#e9eef4" : "#111111";
  const muted = darkTheme ? "#b3bdc9" : "#2b2b2b";
  const spineCol = darkTheme ? "#b3bdc9" : "#111111";
  const stageBg = getStageBackdrop(viewer, viewer?.uniforms?.uBg?.value || null);

  if (!transparent) {
    ctx.fillStyle = pageBg;
    ctx.fillRect(0, 0, W, H);
  }

  const s = scaleFactor;
  const fx = L.fx * s, fy = L.fyTop * s, fw = L.fw * s, fh = L.fh * s;

  // Draw the 3D stage image inside the plot box
  ctx.save();
  if (!transparent) {
    ctx.fillStyle = stageBg.hex;
    ctx.fillRect(fx, fy, fw, fh);
  }
  try { ctx.drawImage(volRender.canvas, fx, fy, fw, fh); } catch { /* headless fallback */ }
  ctx.restore();

  const m = sceneMeta(viewer);
  const leg = getLegendInfo(viewer);
  const sc = getScaleInfo(viewer, L.fw, L.fh);

  // R200c dashed circle inside the 3D panel when guides enabled or within view
  const r200Px = sc.pxPerKpc * m.R200c * s;
  if (o.guides !== false && r200Px > 14 * s && r200Px < fw * 0.68) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(fx, fy, fw, fh);
    ctx.clip();
    ctx.strokeStyle = "#d9c38c";
    ctx.lineWidth = 1.05 * s;
    ctx.setLineDash([4.5 * s, 3.2 * s]);
    ctx.beginPath();
    ctx.arc(fx + fw / 2, fy + fh / 2, r200Px, 0, 2 * Math.PI);
    ctx.stroke();
    ctx.setLineDash([]);
    drawCMCanvas(ctx, `$R_{200\\mathrm{c}} = ${Math.round(m.R200c)}$ kpc`, fx + fw / 2 + r200Px * 0.707 + 5 * s, fy + fh / 2 - r200Px * 0.707 - 4 * s, 9.8 * s, {color: "#d9c38c"});
    ctx.restore();
  }

  // Physical scale bar inside bottom-right of the 3D panel (clean publication rule + larger CM label)
  if (o.scaleBar !== false) {
    const bw = sc.barPx * s;
    const bx = fx + fw - 16 * s - bw, by = fy + fh - 16 * s;
    ctx.save();
    ctx.strokeStyle = "rgba(5, 7, 11, 0.78)";
    ctx.lineWidth = 3.4 * s;
    ctx.beginPath();
    ctx.moveTo(bx, by - 4.2 * s); ctx.lineTo(bx, by); ctx.lineTo(bx + bw, by); ctx.lineTo(bx + bw, by - 4.2 * s);
    ctx.stroke();
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 1.6 * s;
    ctx.beginPath();
    ctx.moveTo(bx, by - 4.2 * s); ctx.lineTo(bx, by); ctx.lineTo(bx + bw, by); ctx.lineTo(bx + bw, by - 4.2 * s);
    ctx.stroke();
    drawCMCanvas(ctx, sc.label, bx + bw / 2, by - 7.0 * s, 10.5 * s, {align: "center", color: "#ffffff"});
    ctx.restore();
  }

  // Sightlines legend inside top-left of the 3D panel (frameless publication legend, larger font)
  if (o.sightlines !== false && m.snap.linesMode !== "none") {
    const items = [
      ["#e9eef4", "selected ray", 2.2],
      ["#8d97a6", "library", 1.3],
      ["#7db2f0", "generated", 1.3],
      ["#f39a5c", "custom", 1.3]
    ];
    const lx = fx + 12 * s, ly = fy + 16 * s, rowH = 14.5 * s;
    ctx.save();
    items.forEach(([col, label, lw], idx) => {
      const ry = ly + idx * rowH;
      ctx.strokeStyle = col;
      ctx.lineWidth = lw * s;
      ctx.beginPath();
      ctx.moveTo(lx, ry - 3.4 * s);
      ctx.lineTo(lx + 18 * s, ry - 3.4 * s);
      ctx.stroke();
      drawCMCanvas(ctx, label, lx + 23 * s, ry, 9.8 * s, {color: "#e9eef4"});
    });
    ctx.restore();
  }

  // Stars & dust annotation inside bottom-left of the 3D panel when star layer is active
  if (viewer?.stars) {
    const stTxt = m.snap.layers?.dust !== false ? `stars: $g, r, i$ asinh + 3D dust (${m.dustLawShort})` : "stars: $g, r, i$ asinh";
    drawCMCanvas(ctx, stTxt, fx + 12 * s, fy + fh - 13 * s, 9.6 * s, {color: "#d9c38c"});
  }

  // Boxed 4-sided spines + inward-pointing major & minor ticks on ALL FOUR SIDES
  ctx.save();
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 1.0 * s;
  for (const t of sc.xTicks) {
    const tx = fx + t.frac * fw;
    ctx.beginPath();
    ctx.moveTo(tx, fy + fh); ctx.lineTo(tx, fy + fh - 5.5 * s);
    ctx.moveTo(tx, fy); ctx.lineTo(tx, fy + 5.5 * s);
    ctx.stroke();
    drawCMCanvas(ctx, t.mathLabel, tx, fy + fh + 14.5 * s, 10.5 * s, {align: "center", color: ink});
  }
  ctx.lineWidth = 0.7 * s;
  for (const t of sc.xMinor) {
    const tx = fx + t.frac * fw;
    ctx.beginPath();
    ctx.moveTo(tx, fy + fh); ctx.lineTo(tx, fy + fh - 2.8 * s);
    ctx.moveTo(tx, fy); ctx.lineTo(tx, fy + 2.8 * s);
    ctx.stroke();
  }
  ctx.lineWidth = 1.0 * s;
  for (const t of sc.yTicks) {
    const ty = fy + t.frac * fh;
    ctx.beginPath();
    ctx.moveTo(fx, ty); ctx.lineTo(fx + 5.5 * s, ty);
    ctx.moveTo(fx + fw, ty); ctx.lineTo(fx + fw - 5.5 * s, ty);
    ctx.stroke();
    drawCMCanvas(ctx, t.mathLabel, fx - 6.5 * s, ty + 3.6 * s, 10.5 * s, {align: "right", color: ink});
  }
  ctx.lineWidth = 0.7 * s;
  for (const t of sc.yMinor) {
    const ty = fy + t.frac * fh;
    ctx.beginPath();
    ctx.moveTo(fx, ty); ctx.lineTo(fx + 2.8 * s, ty);
    ctx.moveTo(fx + fw, ty); ctx.lineTo(fx + fw - 2.8 * s, ty);
    ctx.stroke();
  }
  ctx.strokeStyle = spineCol;
  ctx.lineWidth = 1.05 * s;
  ctx.strokeRect(fx, fy, fw, fh);
  ctx.restore();

  // Physical axis labels in Computer Modern with square-bracket units (12.2 pt)
  drawCMCanvas(ctx, `$\\Delta x\\ [\\mathrm{${sc.unitLabel}}]$`, fx + fw / 2, fy + fh + 32 * s, 12.2 * s, {align: "center", color: ink});
  drawCMCanvas(ctx, `$\\Delta y\\ [\\mathrm{${sc.unitLabel}}]$`, fx - 38 * s, fy + fh / 2, 12.2 * s, {align: "center", color: ink, rotateDeg: -90});

  // Collective Galaxy Properties Header above the 3D panel (centered over the plot box, no "integral/volume mode")
  if (o.stamp !== false) {
    const {line1, line2} = formatGalaxyHeaderLines(m);
    drawCMCanvas(ctx, line1, fx + fw / 2, fy - 24 * s, 11.4 * s, {align: "center", color: ink});
    drawCMCanvas(ctx, line2, fx + fw / 2, fy - 9 * s, 10.2 * s, {align: "center", color: muted});
  }

  // Full-height Vertical Colorbar on the right of the 3D panel
  if (o.legend !== false) {
    const cbX = L.cbX * s, cbY = fy, cbW = L.cbW * s, cbH = fh;
    const stopCount = Math.max(1, leg.stops.length);
    const sh = cbH / stopCount;
    ctx.save();
    // Draw stops bottom-to-top so index 0 (lo) is at bottom (cbY + cbH) and index N-1 (hi) is at top (cbY)
    leg.stops.forEach(([r, g, b], i) => {
      const ry = cbY + cbH - (i + 1) * sh;
      ctx.fillStyle = `rgb(${r},${g},${b})`;
      ctx.fillRect(cbX, ry - 0.3 * s, cbW, sh + 0.6 * s);
    });
    // Inward ticks on left and right sides of the vertical colorbar
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 0.9 * s;
    for (const tk of leg.ticks) {
      const ty = cbY + (1 - tk.frac) * cbH;
      ctx.beginPath();
      ctx.moveTo(cbX, ty); ctx.lineTo(cbX + 4.0 * s, ty);
      ctx.moveTo(cbX + cbW, ty); ctx.lineTo(cbX + cbW - 4.0 * s, ty);
      ctx.stroke();
      drawCMCanvas(ctx, tk.mathLabel, cbX + cbW + 6.5 * s, ty + 3.6 * s, 10.5 * s, {align: "left", color: ink});
    }
    ctx.lineWidth = 0.65 * s;
    for (const tk of leg.minorTicks) {
      const ty = cbY + (1 - tk.frac) * cbH;
      ctx.beginPath();
      ctx.moveTo(cbX, ty); ctx.lineTo(cbX + 2.2 * s, ty);
      ctx.moveTo(cbX + cbW, ty); ctx.lineTo(cbX + cbW - 2.2 * s, ty);
      ctx.stroke();
    }
    ctx.strokeStyle = spineCol;
    ctx.lineWidth = 1.0 * s;
    ctx.strokeRect(cbX, cbY, cbW, cbH);
    // Vertical rotated LaTeX label to the right of colorbar tick numbers (12.2 pt)
    drawCMCanvas(ctx, leg.titleMath, cbX + cbW + 50 * s, cbY + cbH / 2, 12.2 * s, {align: "center", color: ink, rotateDeg: -90});
    ctx.restore();
  }

  // Centered publication caption block below the figure
  if (L.capLines.length) {
    let cy = fy + fh + (L.xAxisSpace + 8) * s;
    for (const line of L.capLines) {
      drawCMCanvas(ctx, line, L.centerX * s, cy, 9.8 * s, {align: "center", color: muted});
      cy += 14.0 * s;
    }
  }

  const filename = o.filename || buildFilename(viewer, volRender.width, volRender.height, "png");
  const dataUrl = typeof figCanvas.toDataURL === "function" ? figCanvas.toDataURL("image/png") : "";
  const stageDataUrl = typeof volRender.canvas?.toDataURL === "function" ? volRender.canvas.toDataURL("image/png") : "";
  const rawBlob = typeof figCanvas.toBlob === "function"
    ? await new Promise(res => figCanvas.toBlob(res, "image/png"))
    : null;
  let blob = rawBlob;
  if (rawBlob) {
    try {
      const arr = new Uint8Array(await rawBlob.arrayBuffer());
      const withDpi = injectPngDpi(arr, dpi);
      blob = new Blob([withDpi], {type: "image/png"});
    } catch { blob = rawBlob; }
  } else {
    const bytes = decodePngDataUrl(dataUrl);
    if (bytes) {
      blob = new Blob([injectPngDpi(bytes, dpi)], {type: "image/png"});
    }
  }
  if (o.download !== false && blob) triggerDownload(blob, filename);
  return {blob, filename, width: volRender.width, height: volRender.height, figWidth: W, figHeight: H, dpi, dataUrl, stageDataUrl};
}

/* ---- 2. exportSVG: Publication Vector SVG with Computer Modern vector glyphs & vertical colorbar ---- */
export async function exportSVG(viewer, opts = {}) {
  const o = opts && typeof opts === "object" ? opts : {};
  const L = getPubLayout(viewer, o);
  const volRender = await renderHighDPI(viewer, {aspect: L.fw / L.fh, ...o, sceneLines: false});
  const pngDataUrl = typeof volRender.canvas?.toDataURL === "function" ? volRender.canvas.toDataURL("image/png") : "";
  const m = sceneMeta(viewer);
  const leg = getLegendInfo(viewer);
  const sc = getScaleInfo(viewer, L.fw, L.fh);
  const lines = o.sightlines === false ? [] : projectVisibleSightlines(viewer, L.fw, L.fh);
  const latex = buildLatexCaption(viewer);
  const stageBg = getStageBackdrop(viewer, viewer?.uniforms?.uBg?.value || null);

  const darkTheme = o.background === "dark";
  const transparent = o.background === "transparent";
  const pageBg = darkTheme ? BG_HEX : "#ffffff";
  const ink = darkTheme ? "#e9eef4" : "#111111";
  const muted = darkTheme ? "#b3bdc9" : "#2b2b2b";
  const spineCol = darkTheme ? "#b3bdc9" : "#111111";

  const fx = L.fx, fy = L.fyTop, fw = L.fw, fh = L.fh;
  const r200Px = sc.pxPerKpc * m.R200c;

  // Vertical gradient stops: y1="100%" (bottom = lo) to y2="0%" (top = hi)
  const gradStops = leg.stops.map(([r, g, b], i) => {
    const pct = ((i / Math.max(1, leg.stops.length - 1)) * 100).toFixed(2);
    return `<stop offset="${pct}%" stop-color="rgb(${r},${g},${b})"/>`;
  }).join("");

  const xTickSvg = sc.xTicks.map(t => {
    const x = +(fx + t.frac * fw).toFixed(2);
    return `<line x1="${x}" y1="${fy + fh}" x2="${x}" y2="${fy + fh - 5.5}" stroke="#ffffff" stroke-width="1.0"/>` +
      `<line x1="${x}" y1="${fy}" x2="${x}" y2="${fy + 5.5}" stroke="#ffffff" stroke-width="1.0"/>` +
      drawCMSvg(t.mathLabel, x, fy + fh + 14.5, 10.5, {align: "center", color: ink});
  }).join("");

  const xMinorSvg = sc.xMinor.map(t => {
    const x = +(fx + t.frac * fw).toFixed(2);
    return `<line x1="${x}" y1="${fy + fh}" x2="${x}" y2="${fy + fh - 2.8}" stroke="#ffffff" stroke-width="0.7"/>` +
      `<line x1="${x}" y1="${fy}" x2="${x}" y2="${fy + 2.8}" stroke="#ffffff" stroke-width="0.7"/>`;
  }).join("");

  const yTickSvg = sc.yTicks.map(t => {
    const y = +(fy + t.frac * fh).toFixed(2);
    return `<line x1="${fx}" y1="${y}" x2="${fx + 5.5}" y2="${y}" stroke="#ffffff" stroke-width="1.0"/>` +
      `<line x1="${fx + fw}" y1="${y}" x2="${fx + fw - 5.5}" y2="${y}" stroke="#ffffff" stroke-width="1.0"/>` +
      drawCMSvg(t.mathLabel, fx - 6.5, y + 3.6, 10.5, {align: "right", color: ink});
  }).join("");

  const yMinorSvg = sc.yMinor.map(t => {
    const y = +(fy + t.frac * fh).toFixed(2);
    return `<line x1="${fx}" y1="${y}" x2="${fx + 2.8}" y2="${y}" stroke="#ffffff" stroke-width="0.7"/>` +
      `<line x1="${fx + fw}" y1="${y}" x2="${fx + fw - 2.8}" y2="${y}" stroke="#ffffff" stroke-width="0.7"/>`;
  }).join("");

  const linesSvg = lines.map(l => {
    const x1 = +(fx + l.x1).toFixed(2), y1 = +(fy + l.y1).toFixed(2);
    const x2 = +(fx + l.x2).toFixed(2), y2 = +(fy + l.y2).toFixed(2);
    const sw = l.selected ? 2.2 : 1.1;
    const op = l.selected ? 0.92 : l.kind === "custom" ? 0.65 : l.kind === "generated" ? 0.45 : 0.25;
    return `<g data-sightline="${escXml(l.id)}">` +
      `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${l.color}" stroke-width="${sw}" stroke-opacity="${op}" stroke-linecap="round"/>` +
      (l.selected ? `<circle cx="${x1}" cy="${y1}" r="2.4" fill="${l.color}"/><circle cx="${x2}" cy="${y2}" r="3.2" fill="${l.color}"/>` : "") +
      `</g>`;
  }).join("");

  const guideSvg = (opts.guides !== false && r200Px > 14 && r200Px < fw * 0.68)
    ? `<circle cx="${fx + fw / 2}" cy="${fy + fh / 2}" r="${r200Px.toFixed(2)}" fill="none" stroke="#d9c38c" stroke-width="1.05" stroke-dasharray="4.5 3.2" stroke-opacity="0.85"/>` +
      drawCMSvg(`$R_{200\\mathrm{c}} = ${Math.round(m.R200c)}$ kpc`, fx + fw / 2 + r200Px * 0.707 + 5, fy + fh / 2 - r200Px * 0.707 - 4, 9.8, {color: "#d9c38c"})
    : "";

  const scaleBarW = +sc.barPx.toFixed(2);
  const sbX = +(fx + fw - 16 - scaleBarW).toFixed(2), sbY = fy + fh - 16;
  const scaleSvg = opts.scaleBar !== false
    ? `<g id="scale-bar">` +
      `<path d="M${sbX} ${sbY - 4.2} V${sbY} H${(sbX + scaleBarW).toFixed(2)} V${sbY - 4.2}" fill="none" stroke="#05070b" stroke-opacity="0.78" stroke-width="3.4"/>` +
      `<path d="M${sbX} ${sbY - 4.2} V${sbY} H${(sbX + scaleBarW).toFixed(2)} V${sbY - 4.2}" fill="none" stroke="#ffffff" stroke-width="1.6"/>` +
      drawCMSvg(sc.label, sbX + scaleBarW / 2, sbY - 7.0, 10.5, {align: "center", color: "#ffffff"}) +
      `</g>`
    : "";

  const hdr = formatGalaxyHeaderLines(m);
  const stampSvg = opts.stamp !== false
    ? drawCMSvg(hdr.line1, fx + fw / 2, fy - 24, 11.4, {align: "center", color: ink}) +
      drawCMSvg(hdr.line2, fx + fw / 2, fy - 9, 10.2, {align: "center", color: muted})
    : "";

  const cbX = L.cbX, cbY = fy, cbW = L.cbW, cbH = fh;
  const cbTicks = leg.ticks.map(t => {
    const ty = +(cbY + (1 - t.frac) * cbH).toFixed(2);
    return `<line x1="${cbX}" y1="${ty}" x2="${cbX + 4.0}" y2="${ty}" stroke="#ffffff" stroke-width="0.9"/>` +
      `<line x1="${cbX + cbW}" y1="${ty}" x2="${cbX + cbW - 4.0}" y2="${ty}" stroke="#ffffff" stroke-width="0.9"/>` +
      drawCMSvg(t.mathLabel, cbX + cbW + 6.5, ty + 3.6, 10.5, {align: "left", color: ink});
  }).join("");

  const cbMinors = leg.minorTicks.map(t => {
    const ty = +(cbY + (1 - t.frac) * cbH).toFixed(2);
    return `<line x1="${cbX}" y1="${ty}" x2="${cbX + 2.2}" y2="${ty}" stroke="#ffffff" stroke-width="0.65"/>` +
      `<line x1="${cbX + cbW}" y1="${ty}" x2="${cbX + cbW - 2.2}" y2="${ty}" stroke="#ffffff" stroke-width="0.65"/>`;
  }).join("");

  const legendSvg = opts.legend !== false
    ? `<g id="colorbar">` +
      `<rect x="${cbX}" y="${cbY}" width="${cbW}" height="${cbH}" fill="url(#cmap-grad)" stroke="${spineCol}" stroke-width="1.0"/>` +
      cbTicks + cbMinors +
      drawCMSvg(leg.titleMath, cbX + cbW + 50, cbY + cbH / 2, 12.2, {align: "center", color: ink, rotateDeg: -90}) +
      `</g>`
    : "";

  const capSvg = L.capLines.map((line, idx) =>
    drawCMSvg(line, L.centerX, fy + fh + L.xAxisSpace + 8 + idx * 14.0, 9.8, {align: "center", color: muted})
  ).join("");

  const metaJson = JSON.stringify({
    generator: "CGM 3D Explorer exportSVG (pubplot house style)",
    timestamp: new Date().toISOString(),
    deepLink: buildDeepLink(viewer),
    latexCaption: latex,
    scene: m.snap
  }, null, 2);

  const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${L.PW} ${L.PH}" width="${L.PW}" height="${L.PH}">
  <metadata>
    <scene-json>${escXml(metaJson)}</scene-json>
    <latex-caption>${escXml(latex)}</latex-caption>
  </metadata>
  <defs>
    <linearGradient id="cmap-grad" x1="0%" y1="100%" x2="0%" y2="0%">${gradStops}</linearGradient>
    <clipPath id="stage-clip"><rect x="${fx}" y="${fy}" width="${fw}" height="${fh}"/></clipPath>
  </defs>
  ${transparent ? "" : `<rect x="0" y="0" width="${L.PW}" height="${L.PH}" fill="${pageBg}"/>`}
  ${stampSvg}
  <g clip-path="url(#stage-clip)">
    ${transparent ? "" : `<rect x="${fx}" y="${fy}" width="${fw}" height="${fh}" fill="${stageBg.hex}"/>`}
    <image href="${sanitizePngDataUrl(pngDataUrl)}" x="${fx}" y="${fy}" width="${fw}" height="${fh}" preserveAspectRatio="xMidYMid meet"/>
    ${guideSvg}
    ${linesSvg}
    ${scaleSvg}
  </g>
  <rect x="${fx}" y="${fy}" width="${fw}" height="${fh}" fill="none" stroke="${spineCol}" stroke-width="1.05"/>
  ${xTickSvg}
  ${xMinorSvg}
  ${yTickSvg}
  ${yMinorSvg}
  ${drawCMSvg(`$\\Delta x\\ [\\mathrm{${sc.unitLabel}}]$`, fx + fw / 2, fy + fh + 32, 12.2, {align: "center", color: ink})}
  ${drawCMSvg(`$\\Delta y\\ [\\mathrm{${sc.unitLabel}}]$`, fx - 38, fy + fh / 2, 12.2, {align: "center", color: ink, rotateDeg: -90})}
  ${legendSvg}
  ${capSvg}
</svg>`;

  const filename = o.filename || buildFilename(viewer, volRender.width, volRender.height, "svg");
  const blob = new Blob([svg], {type: "image/svg+xml;charset=utf-8"});
  if (o.download !== false) triggerDownload(blob, filename);
  return {blob, filename, svg, latex};
}

/* ---- 3. exportPDF: Zero-dependency single-page PDF 1.4 generator with Computer Modern vector glyphs ---- */
async function deflateBytes(uint8) {
  if (typeof CompressionStream !== "undefined") {
    try {
      const cs = new CompressionStream("deflate");
      const writer = cs.writable.getWriter();
      const bufPromise = new Response(cs.readable).arrayBuffer();
      await writer.write(uint8);
      await writer.close();
      const buf = await bufPromise;
      return new Uint8Array(buf);
    } catch { /* fallback to uncompressed zlib wrapper */ }
  }
  const chunks = [];
  let adlerA = 1, adlerB = 0;
  for (let i = 0; i < uint8.length; i++) {
    adlerA = (adlerA + uint8[i]) % 65521;
    adlerB = (adlerB + adlerA) % 65521;
  }
  chunks.push(new Uint8Array([0x78, 0x01]));
  let pos = 0;
  while (pos < uint8.length) {
    const len = Math.min(65535, uint8.length - pos);
    const last = pos + len >= uint8.length ? 1 : 0;
    const hdr = new Uint8Array(5);
    hdr[0] = last;
    hdr[1] = len & 0xff; hdr[2] = (len >> 8) & 0xff;
    const nlen = (~len) & 0xffff;
    hdr[3] = nlen & 0xff; hdr[4] = (nlen >> 8) & 0xff;
    chunks.push(hdr, uint8.subarray(pos, pos + len));
    pos += len;
  }
  const adler = new Uint8Array([(adlerB >> 8) & 0xff, adlerB & 0xff, (adlerA >> 8) & 0xff, adlerA & 0xff]);
  chunks.push(adler);
  const total = chunks.reduce((a, c) => a + c.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) { out.set(c, off); off += c.length; }
  return out;
}

export async function exportPDF(viewer, opts = {}) {
  const o = opts && typeof opts === "object" ? opts : {};
  const L = getPubLayout(viewer, o);
  const {canvas, width: W, height: H} = await renderHighDPI(viewer, {aspect: L.fw / L.fh, ...o});
  const ctx = canvas.getContext?.("2d");
  if (!ctx) throw new Error("2D canvas context unavailable for PDF export");
  const stageBg = getStageBackdrop(viewer, viewer?.uniforms?.uBg?.value || null);
  const rgba = ctx.getImageData(0, 0, W, H).data;
  if (!rgba || rgba.length < W * H * 4) throw new Error("Canvas pixel buffer incomplete for PDF export");
  const rgb = new Uint8Array(W * H * 3);
  for (let i = 0, j = 0; i < W * H * 4; i += 4, j += 3) {
    const a = rgba[i + 3] / 255;
    rgb[j] = Math.round(rgba[i] * a + stageBg.rgb[0] * (1 - a));
    rgb[j + 1] = Math.round(rgba[i + 1] * a + stageBg.rgb[1] * (1 - a));
    rgb[j + 2] = Math.round(rgba[i + 2] * a + stageBg.rgb[2] * (1 - a));
  }
  const compressedImg = await deflateBytes(rgb);

  const m = sceneMeta(viewer);
  const leg = getLegendInfo(viewer);
  const sc = getScaleInfo(viewer, L.fw, L.fh);

  const PW = L.PW, PH = L.PH;
  const fx = L.fx, fy = L.fyPdf, fw = L.fw, fh = L.fh;
  const cmds = [];

  const darkTheme = o.background === "dark";
  const transparent = o.background === "transparent";
  const inkRgb = darkTheme ? [0.914, 0.933, 0.957] : [0.067, 0.067, 0.067];
  const mutedRgb = darkTheme ? [0.702, 0.741, 0.788] : [0.169, 0.169, 0.169];
  const spineRgb = darkTheme ? [0.702, 0.741, 0.788] : [0.067, 0.067, 0.067];

  if (!transparent) {
    if (darkTheme) cmds.push("0.020 0.027 0.043 rg", `0 0 ${PW} ${PH} re f`);
    else cmds.push("1 1 1 rg", `0 0 ${PW} ${PH} re f`);
  }

  // Draw embedded high-DPI 3D stage XObject
  cmds.push("q", `${fw} 0 0 ${fh} ${fx} ${fy} cm`, "/Im0 Do", "Q");

  // Dashed R200c circle inside the 3D frame when guides enabled or within view
  const r200Pt = sc.pxPerKpc * m.R200c;
  if (o.guides !== false && r200Pt > 14 && r200Pt < fw * 0.68) {
    const cx = fx + fw / 2, cy = fy + fh / 2, r = r200Pt, k = 0.55228475 * r;
    cmds.push(
      "q", `${fx} ${fy} ${fw} ${fh} re W n`,
      "0.851 0.765 0.549 RG", "1.05 w", "[4.5 3.2] 0 d",
      `${(cx + r).toFixed(2)} ${cy.toFixed(2)} m`,
      `${(cx + r).toFixed(2)} ${(cy + k).toFixed(2)} ${(cx + k).toFixed(2)} ${(cy + r).toFixed(2)} ${cx.toFixed(2)} ${(cy + r).toFixed(2)} c`,
      `${(cx - k).toFixed(2)} ${(cy + r).toFixed(2)} ${(cx - r).toFixed(2)} ${(cy + k).toFixed(2)} ${(cx - r).toFixed(2)} ${cy.toFixed(2)} c`,
      `${(cx - r).toFixed(2)} ${(cy - k).toFixed(2)} ${(cx - k).toFixed(2)} ${(cy - r).toFixed(2)} ${cx.toFixed(2)} ${(cy - r).toFixed(2)} c`,
      `${(cx + k).toFixed(2)} ${(cy - r).toFixed(2)} ${(cx + r).toFixed(2)} ${(cy - k).toFixed(2)} ${(cx + r).toFixed(2)} ${cy.toFixed(2)} c S`,
      "[] 0 d"
    );
    drawCMPdf(cmds, `$R_{200\\mathrm{c}} = ${Math.round(m.R200c)}$ kpc`, cx + r * 0.707 + 5, cy + r * 0.707 + 4, 9.8, {rgb: [0.851, 0.765, 0.549]});
    cmds.push("Q");
  }

  // Vector physical scale bar inside bottom-right of the 3D frame
  if (o.scaleBar !== false) {
    const bw = +sc.barPx.toFixed(2);
    const bx = +(fx + fw - 16 - bw).toFixed(2), by = fy + 16;
    cmds.push(
      "0.020 0.027 0.043 RG", "3.4 w",
      `${bx} ${by + 4.2} m ${bx} ${by} l ${(bx + bw).toFixed(2)} ${by} l ${(bx + bw).toFixed(2)} ${by + 4.2} l S`,
      "1 1 1 RG", "1.6 w",
      `${bx} ${by + 4.2} m ${bx} ${by} l ${(bx + bw).toFixed(2)} ${by} l ${(bx + bw).toFixed(2)} ${by + 4.2} l S`
    );
    drawCMPdf(cmds, sc.label, bx + bw / 2, by + 7.0, 10.5, {align: "center", rgb: [1, 1, 1]});
  }

  // Sightlines legend inside top-left of the 3D frame (larger 9.8 pt font)
  if (o.sightlines !== false && m.snap.linesMode !== "none") {
    const items = [
      [[0.914, 0.933, 0.957], "selected ray", 2.2],
      [[0.553, 0.592, 0.651], "library", 1.3],
      [[0.490, 0.698, 0.941], "generated", 1.3],
      [[0.953, 0.604, 0.361], "custom", 1.3]
    ];
    const lx = fx + 12, ly = fy + fh - 16, rowH = 14.5;
    items.forEach(([col, label, lw], idx) => {
      const ry = ly - idx * rowH;
      cmds.push(`${col[0]} ${col[1]} ${col[2]} RG`, `${lw} w`, `${lx} ${(ry + 3.4).toFixed(2)} m ${lx + 18} ${(ry + 3.4).toFixed(2)} l S`);
      drawCMPdf(cmds, label, lx + 23, ry, 9.8, {rgb: [0.914, 0.933, 0.957]});
    });
  }

  // Stars & dust note inside bottom-left of the 3D frame when stars are active
  if (viewer?.stars) {
    const stTxt = m.snap.layers?.dust !== false ? `stars: $g, r, i$ asinh + 3D dust (${m.dustLawShort})` : "stars: $g, r, i$ asinh";
    drawCMPdf(cmds, stTxt, fx + 12, fy + 13, 9.6, {rgb: [0.851, 0.765, 0.549]});
  }

  // 4-sided inward major and minor ticks on the 3D panel (white over dark 3D image per pubplot.py box_ticks)
  cmds.push("1 1 1 RG", "1.0 w");
  for (const t of sc.xTicks) {
    const x = +(fx + t.frac * fw).toFixed(2);
    cmds.push(`${x} ${fy} m ${x} ${(fy + 5.5).toFixed(2)} l S`, `${x} ${fy + fh} m ${x} ${(fy + fh - 5.5).toFixed(2)} l S`);
    drawCMPdf(cmds, t.mathLabel, x, fy - 14.5, 10.5, {align: "center", rgb: inkRgb});
  }
  cmds.push("1 1 1 RG", "0.7 w");
  for (const t of sc.xMinor) {
    const x = +(fx + t.frac * fw).toFixed(2);
    cmds.push(`${x} ${fy} m ${x} ${(fy + 2.8).toFixed(2)} l S`, `${x} ${fy + fh} m ${x} ${(fy + fh - 2.8).toFixed(2)} l S`);
  }
  cmds.push("1 1 1 RG", "1.0 w");
  for (const t of sc.yTicks) {
    const y = +(fy + (1 - t.frac) * fh).toFixed(2);
    cmds.push(`${fx} ${y} m ${(fx + 5.5).toFixed(2)} ${y} l S`, `${fx + fw} ${y} m ${(fx + fw - 5.5).toFixed(2)} ${y} l S`);
    drawCMPdf(cmds, t.mathLabel, fx - 6.5, y - 3.6, 10.5, {align: "right", rgb: inkRgb});
  }
  cmds.push("1 1 1 RG", "0.7 w");
  for (const t of sc.yMinor) {
    const y = +(fy + (1 - t.frac) * fh).toFixed(2);
    cmds.push(`${fx} ${y} m ${(fx + 2.8).toFixed(2)} ${y} l S`, `${fx + fw} ${y} m ${(fx + fw - 2.8).toFixed(2)} ${y} l S`);
  }

  // Boxed 4-sided frame border
  cmds.push(`${spineRgb[0]} ${spineRgb[1]} ${spineRgb[2]} RG`, "1.05 w", `${fx} ${fy} ${fw} ${fh} re S`);

  // Physical axis labels in Computer Modern (12.2 pt)
  drawCMPdf(cmds, `$\\Delta x\\ [\\mathrm{${sc.unitLabel}}]$`, fx + fw / 2, fy - 32, 12.2, {align: "center", rgb: inkRgb});
  drawCMPdf(cmds, `$\\Delta y\\ [\\mathrm{${sc.unitLabel}}]$`, fx - 38, fy + fh / 2, 12.2, {align: "center", rgb: inkRgb, rotateDeg: 90});

  // Collective Galaxy Properties Header above the 3D panel (centered over the plot box, no "integral/volume mode")
  if (o.stamp !== false) {
    const {line1, line2} = formatGalaxyHeaderLines(m);
    drawCMPdf(cmds, line1, fx + fw / 2, fy + fh + 24, 11.4, {align: "center", rgb: inkRgb});
    drawCMPdf(cmds, line2, fx + fw / 2, fy + fh + 9, 10.2, {align: "center", rgb: mutedRgb});
  }

  // Full-height Vertical Colorbar on the right of the 3D panel
  if (o.legend !== false) {
    const cbX = L.cbX, cbY = fy, cbW = L.cbW, cbH = fh;
    const sh = cbH / Math.max(1, leg.stops.length);
    leg.stops.forEach(([r, g, b], i) => {
      const ry = +(cbY + i * sh).toFixed(2);
      cmds.push(`${(r / 255).toFixed(3)} ${(g / 255).toFixed(3)} ${(b / 255).toFixed(3)} rg`, `${cbX} ${ry} ${cbW} ${(sh + 0.35).toFixed(2)} re f`);
    });
    // Inward ticks on both left and right spines of the vertical colorbar
    cmds.push("1 1 1 RG", "0.9 w");
    for (const tk of leg.ticks) {
      const ty = +(cbY + tk.frac * cbH).toFixed(2);
      cmds.push(
        `${cbX} ${ty} m ${(cbX + 4.0).toFixed(2)} ${ty} l S`,
        `${cbX + cbW} ${ty} m ${(cbX + cbW - 4.0).toFixed(2)} ${ty} l S`
      );
      drawCMPdf(cmds, tk.mathLabel, cbX + cbW + 6.5, ty - 3.6, 10.5, {align: "left", rgb: inkRgb});
    }
    cmds.push("1 1 1 RG", "0.65 w");
    for (const tk of leg.minorTicks) {
      const ty = +(cbY + tk.frac * cbH).toFixed(2);
      cmds.push(
        `${cbX} ${ty} m ${(cbX + 2.2).toFixed(2)} ${ty} l S`,
        `${cbX + cbW} ${ty} m ${(cbX + cbW - 2.2).toFixed(2)} ${ty} l S`
      );
    }
    cmds.push(`${spineRgb[0]} ${spineRgb[1]} ${spineRgb[2]} RG`, "1.0 w", `${cbX} ${cbY} ${cbW} ${cbH} re S`);
    // Rotated vertical colorbar title with LaTeX math & square-bracket units (12.2 pt)
    drawCMPdf(cmds, leg.titleMath, cbX + cbW + 50, cbY + cbH / 2, 12.2, {align: "center", rgb: inkRgb, rotateDeg: 90});
  }

  // Centered publication caption block below the x-axis label
  if (L.capLines.length) {
    let cy = fy - L.xAxisSpace - 8;
    for (const line of L.capLines) {
      drawCMPdf(cmds, line, L.centerX, cy, 9.8, {align: "center", rgb: mutedRgb});
      cy -= 14.0;
    }
  }

  const contentBytes = new TextEncoder().encode(cmds.join("\n") + "\n");
  const compressedContent = await deflateBytes(contentBytes);

  // Assemble PDF 1.4 binary (pure vector paths + rasterized 3D XObject)
  const parts = [];
  const offsets = [];
  let byteLen = 0;
  const enc = new TextEncoder();
  const pushStr = s => { const b = enc.encode(s); parts.push(b); byteLen += b.length; };
  const pushBin = b => { parts.push(b); byteLen += b.length; };
  const startObj = id => { offsets[id] = byteLen; pushStr(`${id} 0 obj\n`); };
  const endObj = () => pushStr("\nendobj\n");

  pushStr("%PDF-1.4\n%\xFF\xFF\xFF\xFF\n");
  startObj(1); pushStr("<< /Type /Catalog /Pages 2 0 R >>"); endObj();
  startObj(2); pushStr("<< /Type /Pages /Kids [3 0 R] /Count 1 >>"); endObj();
  startObj(3); pushStr(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PW} ${PH}] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>`); endObj();
  startObj(4);
  pushStr(`<< /Type /XObject /Subtype /Image /Width ${W} /Height ${H} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /Length ${compressedImg.length} >>\nstream\n`);
  pushBin(compressedImg);
  pushStr("\nendstream");
  endObj();
  startObj(5);
  pushStr(`<< /Filter /FlateDecode /Length ${compressedContent.length} >>\nstream\n`);
  pushBin(compressedContent);
  pushStr("\nendstream");
  endObj();

  const xrefOff = byteLen;
  pushStr("xref\n0 6\n0000000000 65535 f \n");
  for (let i = 1; i <= 5; i++) {
    pushStr(String(offsets[i]).padStart(10, "0") + " 00000 n \n");
  }
  pushStr(`trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xrefOff}\n%%EOF\n`);

  const pdfBytes = new Uint8Array(byteLen);
  let p = 0;
  for (const chunk of parts) { pdfBytes.set(chunk, p); p += chunk.length; }

  const filename = o.filename || buildFilename(viewer, W, H, "pdf");
  const blob = new Blob([pdfBytes], {type: "application/pdf"});
  if (o.download !== false) triggerDownload(blob, filename);
  return {blob, filename, bytes: pdfBytes, width: W, height: H, pageWidthPt: PW, pageHeightPt: PH};
}

/* ---- 4. Client-Side Publication Spectra Figure Export (PDF & 400 dpi PNG when server is offline or non-default galaxy) ---- */
export async function exportSpectraPublication(spectraCanvas, meta = {}, fmt = "pdf") {
  if (!spectraCanvas || typeof spectraCanvas !== "object") {
    throw new Error("Spectra canvas is required for publication export");
  }
  const m = meta && typeof meta === "object" ? meta : {};
  const PW = 540.0; // 7.50 in * 72 pt/in
  const cw = Number.isFinite(+spectraCanvas.width) && +spectraCanvas.width > 0 ? +spectraCanvas.width : 800;
  const ch = Number.isFinite(+spectraCanvas.height) && +spectraCanvas.height > 0 ? +spectraCanvas.height : 600;
  const fx = 52, fw = 466, fh = +(fw * (ch / Math.max(1, cw))).toFixed(1);
  const topPad = 32, botPad = 42;
  const simTex = escLatex(m.sim || "TNG50-1");
  const nounTex = escLatex(m.noun || "Subhalo");
  const galTex = escLatex(m.galId || "");
  const rayTex = escLatex(m.sightlineId || "sightline");
  const vLo = Number.isFinite(+m.vLo) ? +m.vLo : -400;
  const vHi = Number.isFinite(+m.vHi) ? +m.vHi : 400;
  const hdrTitle = `${simTex}    ${nounTex} ${galTex}    Sightline ${escLatex(m.sightlineId || "")}`;
  const capText = m.caption || `Figure: ${simTex} ${escLatex(m.noun || "subhalo")} ${galTex} (${rayTex}). Absorption spectra across [${vLo}, ${vHi}] km s$^{-1}$ relative to $V_{\\mathrm{sys}}$.${m.ionModel ? ` Ion model: ${escLatex(m.ionModel)}.` : ""}`;
  const capLines = wrapCMText(capText, 9.8, 464);
  const capSpace = capLines.length * 14.0 + 14;
  const PH = +(topPad + fh + botPad + capSpace).toFixed(1);
  const centerX = +(PW / 2).toFixed(1);

  if (fmt === "png") {
    if (typeof document === "undefined") throw new Error("Document is unavailable for spectra PNG export");
    const dpi = 400, s = dpi / 72;
    const W = Math.max(1, Math.round(PW * s)), H = Math.max(1, Math.round(PH * s));
    const cv = document.createElement("canvas");
    cv.width = W; cv.height = H;
    const ctx = cv.getContext?.("2d");
    if (!ctx) throw new Error("2D canvas context unavailable for spectra PNG export");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, W, H);
    drawCMCanvas(ctx, hdrTitle, (fx + fw / 2) * s, (topPad - 10) * s, 11.2 * s, {align: "center", color: "#111111"});
    ctx.drawImage(spectraCanvas, fx * s, topPad * s, fw * s, fh * s);
    ctx.strokeStyle = "#111111";
    ctx.lineWidth = 1.05 * s;
    ctx.strokeRect(fx * s, topPad * s, fw * s, fh * s);
    drawCMCanvas(ctx, "$V_{\\mathrm{LOS}} - V_{\\mathrm{sys}}\\ [\\mathrm{km\\,s^{-1}}]$", (fx + fw / 2) * s, (topPad + fh + 28) * s, 12.0 * s, {align: "center", color: "#111111"});
    drawCMCanvas(ctx, "Normalized flux", (fx - 32) * s, (topPad + fh / 2) * s, 12.0 * s, {align: "center", color: "#111111", rotateDeg: -90});
    let cy = (topPad + fh + botPad + 4) * s;
    for (const line of capLines) {
      drawCMCanvas(ctx, line, centerX * s, cy, 9.8 * s, {align: "center", color: "#2b2b2b"});
      cy += 14.0 * s;
    }
    const rawBlob = typeof cv.toBlob === "function"
      ? await new Promise(res => cv.toBlob(res, "image/png"))
      : null;
    if (rawBlob) {
      try {
        const arr = new Uint8Array(await rawBlob.arrayBuffer());
        return new Blob([injectPngDpi(arr, 400)], {type: "image/png"});
      } catch {
        return rawBlob;
      }
    }
    const dataUrl = typeof cv.toDataURL === "function" ? cv.toDataURL("image/png") : "";
    const bytes = decodePngDataUrl(dataUrl);
    if (bytes) {
      return new Blob([injectPngDpi(bytes, 400)], {type: "image/png"});
    }
    throw new Error("Spectra PNG encoding failed");
  }

  // Vector PDF 1.4 with Computer Modern axes & centered caption
  const ctx = typeof spectraCanvas.getContext === "function" ? spectraCanvas.getContext("2d") : null;
  if (!ctx) throw new Error("2D canvas context unavailable for spectra PDF export");
  const rgba = ctx.getImageData(0, 0, cw, ch).data;
  if (!rgba || rgba.length < cw * ch * 4) throw new Error("Spectra canvas pixel buffer incomplete for PDF export");
  const rgb = new Uint8Array(cw * ch * 3);
  for (let i = 0, j = 0; i < cw * ch * 4; i += 4, j += 3) {
    const a = rgba[i + 3] / 255;
    rgb[j] = Math.round(rgba[i] * a + 255 * (1 - a));
    rgb[j + 1] = Math.round(rgba[i + 1] * a + 255 * (1 - a));
    rgb[j + 2] = Math.round(rgba[i + 2] * a + 255 * (1 - a));
  }
  const compressedImg = await deflateBytes(rgb);
  const fy = +(botPad + capSpace).toFixed(1);
  const cmds = ["1 1 1 rg", `0 0 ${PW} ${PH} re f`];
  cmds.push("q", `${fw} 0 0 ${fh} ${fx} ${fy} cm`, "/Im0 Do", "Q");
  cmds.push("0.067 0.067 0.067 RG", "1.05 w", `${fx} ${fy} ${fw} ${fh} re S`);
  drawCMPdf(cmds, hdrTitle, fx + fw / 2, fy + fh + 10, 11.2, {align: "center", rgb: [0.07, 0.07, 0.07]});
  drawCMPdf(cmds, "$V_{\\mathrm{LOS}} - V_{\\mathrm{sys}}\\ [\\mathrm{km\\,s^{-1}}]$", fx + fw / 2, fy - 28, 12.0, {align: "center", rgb: [0.07, 0.07, 0.07]});
  drawCMPdf(cmds, "Normalized flux", fx - 32, fy + fh / 2, 12.0, {align: "center", rgb: [0.07, 0.07, 0.07], rotateDeg: 90});
  let cy = fy - botPad - 4;
  for (const line of capLines) {
    drawCMPdf(cmds, line, centerX, cy, 9.8, {align: "center", rgb: [0.17, 0.17, 0.17]});
    cy -= 14.0;
  }
  const contentBytes = new TextEncoder().encode(cmds.join("\n") + "\n");
  const compressedContent = await deflateBytes(contentBytes);

  const parts = [], offsets = [];
  let byteLen = 0;
  const enc = new TextEncoder();
  const pushStr = s => { const b = enc.encode(s); parts.push(b); byteLen += b.length; };
  const pushBin = b => { parts.push(b); byteLen += b.length; };
  const startObj = id => { offsets[id] = byteLen; pushStr(`${id} 0 obj\n`); };
  const endObj = () => pushStr("\nendobj\n");

  pushStr("%PDF-1.4\n%\xFF\xFF\xFF\xFF\n");
  startObj(1); pushStr("<< /Type /Catalog /Pages 2 0 R >>"); endObj();
  startObj(2); pushStr("<< /Type /Pages /Kids [3 0 R] /Count 1 >>"); endObj();
  startObj(3); pushStr(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PW} ${PH}] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>`); endObj();
  startObj(4);
  pushStr(`<< /Type /XObject /Subtype /Image /Width ${cw} /Height ${ch} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /Length ${compressedImg.length} >>\nstream\n`);
  pushBin(compressedImg);
  pushStr("\nendstream");
  endObj();
  startObj(5);
  pushStr(`<< /Filter /FlateDecode /Length ${compressedContent.length} >>\nstream\n`);
  pushBin(compressedContent);
  pushStr("\nendstream");
  endObj();

  const xrefOff = byteLen;
  pushStr("xref\n0 6\n0000000000 65535 f \n");
  for (let i = 1; i <= 5; i++) pushStr(String(offsets[i]).padStart(10, "0") + " 00000 n \n");
  pushStr(`trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xrefOff}\n%%EOF\n`);

  const pdfBytes = new Uint8Array(byteLen);
  let p = 0;
  for (const chunk of parts) { pdfBytes.set(chunk, p); p += chunk.length; }
  return new Blob([pdfBytes], {type: "application/pdf"});
}

/* ---- 5. exportHTML & exportJSON (Programmatic API & Self-Contained Interactive Figure Card) ---- */
export function exportJSON(viewer, opts = {}) {
  const o = opts && typeof opts === "object" ? opts : {};
  const m = sceneMeta(viewer);
  const payload = {
    version: 2,
    timestamp: new Date().toISOString(),
    deepLink: buildDeepLink(viewer),
    latexCaption: buildLatexCaption(viewer),
    latexFigure: buildLatexFigureBlock(viewer),
    scene: m.snap
  };
  const json = JSON.stringify(payload, null, 2);
  const filename = o.filename || buildFilename(viewer, null, null, "json");
  const blob = new Blob([json], {type: "application/json;charset=utf-8"});
  if (o.download !== false) triggerDownload(blob, filename);
  return {blob, filename, json, snapshot: m.snap};
}

export async function exportHTML(viewer, opts = {}) {
  const o = opts && typeof opts === "object" ? opts : {};
  const pngRes = await exportPNG(viewer, {...o, download: false});
  const m = sceneMeta(viewer);
  const L = getPubLayout(viewer, o);
  const lines = projectVisibleSightlines(viewer, L.fw, L.fh);
  const deepLink = buildDeepLink(viewer);
  const safeDeepLink = sanitizeSafeHref(deepLink);
  const safeImgSrc = sanitizePngDataUrl(pngRes.dataUrl);
  const latex = buildLatexFigureBlock(viewer);
  const sceneJson = JSON.stringify(m.snap, null, 2)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");

  // Map sightlines into the publication figure's 3D panel coordinates (fx..fx+fw, fyTop..fyTop+fh)
  const svgLines = lines.map(l => {
    const ions = Object.entries(l.logN || {})
      .filter(([, v]) => Number.isFinite(+v) && +v > 10)
      .slice(0, 6)
      .map(([k, v]) => `${k}: ${(+v).toFixed(2)}`)
      .join(", ");
    return `<line class="sl" x1="${(L.fx + l.x1).toFixed(2)}" y1="${(L.fyTop + l.y1).toFixed(2)}" x2="${(L.fx + l.x2).toFixed(2)}" y2="${(L.fyTop + l.y2).toFixed(2)}" ` +
      `stroke="${l.color}" stroke-width="${l.selected ? 3.5 : 2}" stroke-opacity="${l.selected ? 0.95 : 0.01}" ` +
      `data-id="${escHtml(l.id)}" data-b="${escHtml(l.b_kpc ?? "n/a")}" data-orient="${escHtml(l.orientation)}" data-ions="${escHtml(ions || "none")}"/>`;
  }).join("\n        ");

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escHtml(m.sim)} ${escHtml(m.noun)} ${escHtml(m.galId)} - Publication Figure & Sightline Inspector (${escHtml(m.species)}, ${escHtml(m.mode)})</title>
<style>
  :root { color-scheme: dark; --bg: #07090f; --card: rgba(20,25,40,0.88); --edge: rgba(190,205,255,0.16); --ink: #eef0f7; --muted: #a0a8c0; --accent: #8fa8ff; }
  * { box-sizing: border-box; }
  body { margin: 0; padding: 24px; background: radial-gradient(900px 600px at 15% -10%, rgba(96,72,222,0.28), transparent 60%), var(--bg); color: var(--ink); font: 13.5px/1.5 system-ui, -apple-system, sans-serif; display: grid; justify-content: center; }
  .wrap { max-width: 1080px; width: 100%; display: grid; grid-template-columns: minmax(340px, 720px) minmax(260px, 320px); gap: 18px; align-items: start; }
  @media (max-width: 900px) { .wrap { grid-template-columns: 1fr; } }
  .stage { position: relative; width: 100%; border-radius: 14px; overflow: hidden; border: 1px solid var(--edge); background: #ffffff; box-shadow: 0 18px 48px rgba(0,0,0,0.55); }
  .stage img { display: block; width: 100%; height: auto; }
  .stage svg { position: absolute; inset: 0; width: 100%; height: 100%; }
  .stage .sl { cursor: pointer; transition: stroke-width 0.12s, stroke-opacity 0.12s; }
  .stage .sl:hover { stroke-width: 5px; stroke-opacity: 1 !important; }
  .card { background: var(--card); border: 1px solid var(--edge); border-radius: 14px; padding: 14px; display: flex; flex-direction: column; gap: 10px; }
  h1 { margin: 0; font-size: 15px; font-weight: 600; }
  h2 { margin: 0; font-size: 11px; text-transform: uppercase; letter-spacing: 0.1em; color: var(--muted); font-family: ui-monospace, monospace; }
  .kv { font-family: ui-monospace, monospace; font-size: 12px; color: var(--muted); display: grid; gap: 4px; }
  .kv b { color: var(--ink); font-weight: 500; }
  textarea { width: 100%; min-height: 112px; background: rgba(0,0,0,0.32); color: var(--ink); border: 1px solid var(--edge); border-radius: 8px; padding: 8px; font: 11.5px/1.4 ui-monospace, monospace; resize: vertical; }
  .btn { display: inline-flex; align-items: center; justify-content: center; height: 32px; padding: 0 12px; border-radius: 9px; border: 1px solid var(--accent); background: var(--accent); color: #0a0d18; font-weight: 600; text-decoration: none; cursor: pointer; font-size: 12.5px; }
  .btn.sec { background: rgba(143,168,255,0.12); color: var(--ink); }
</style>
</head>
<body>
  <div class="wrap">
    <div class="stage">
      <img src="${escHtml(safeImgSrc)}" alt="Publication 3D CGM figure">
      <svg viewBox="0 0 ${L.PW} ${L.PH}" aria-label="Interactive sightline overlay">
        ${svgLines}
      </svg>
    </div>
    <div class="card">
      <h1>${escHtml(m.sim)} ${escHtml(m.noun)} ${escHtml(m.galId)} (z = ${escHtml(m.z)})</h1>
      <div class="kv">
        <span>Field: <b>${escHtml(m.species)}</b> (${escHtml(m.mode)})</span>
        ${m.R200c ? `<span>R200c: <b>${Math.round(m.R200c)} kpc</b></span>` : ""}
      </div>
      <h2>Interactive Sightline Inspector</h2>
      <div class="kv" id="sl-info">Hover or tap a sightline on the figure to inspect its ID, impact parameter b, and ion column densities.</div>
      <h2>LaTeX Figure Block</h2>
      <textarea id="latex-cap" readonly>${escHtml(latex)}</textarea>
      <button type="button" class="btn sec" id="copy-cap">Copy LaTeX figure</button>
      <a class="btn" href="${escHtml(safeDeepLink)}" target="_blank" rel="noopener">Open Live 3D View in Explorer</a>
    </div>
  </div>
  <script id="scene-state" type="application/json">${sceneJson}</script>
  <script>
    const info = document.getElementById("sl-info");
    document.querySelectorAll(".sl").forEach(el => {
      const show = () => {
        info.textContent = "";
        const rows = [
          ["ID: ", el.dataset.id || ""],
          ["Orientation: ", el.dataset.orient || ""],
          ["Impact parameter b: ", (el.dataset.b || "") + " kpc"],
          ["log10 N [cm^-2]: ", el.dataset.ions || ""],
        ];
        rows.forEach(([label, val], idx) => {
          if (idx > 0) info.appendChild(document.createElement("br"));
          info.appendChild(document.createTextNode(label));
          const b = document.createElement("b");
          b.textContent = val;
          info.appendChild(b);
        });
      };
      el.addEventListener("mouseenter", show);
      el.addEventListener("click", show);
    });
    document.getElementById("copy-cap").addEventListener("click", async () => {
      const t = document.getElementById("latex-cap");
      t.select();
      try { await navigator.clipboard.writeText(t.value); } catch { document.execCommand("copy"); }
    });
  </script>
</body>
</html>`;

  const filename = o.filename || buildFilename(viewer, pngRes.width, pngRes.height, "html");
  const blob = new Blob([html], {type: "text/html;charset=utf-8"});
  if (o.download !== false) triggerDownload(blob, filename);
  return {blob, filename, html, deepLink, latex};
}
