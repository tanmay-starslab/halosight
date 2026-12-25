// GENERATED FROM ui/src/lib/unifiedTooltip.ts via ui/scripts/build-standalone-tooltip.mjs — DO NOT EDIT DIRECTLY.
var __defProp = Object.defineProperty;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __esm = (fn, res, err) => function __init() {
  if (err) throw err[0];
  try {
    return fn && (res = (0, fn[__getOwnPropNames(fn)[0]])(fn = 0)), res;
  } catch (e) {
    throw err = [e], e;
  }
};
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};

// cgs-inline-tooltip-css:src/styles/unified-tooltip.css
var unified_tooltip_exports = {};
__export(unified_tooltip_exports, {
  default: () => unified_tooltip_default
});
var STYLE_ID, CSS_TEXT, unified_tooltip_default;
var init_unified_tooltip = __esm({
  "cgs-inline-tooltip-css:src/styles/unified-tooltip.css"() {
    STYLE_ID = "cgs-unified-tooltip-styles";
    CSS_TEXT = "/* Lazy-loaded by lib/unifiedTooltip.ts on first tooltip trigger (Wave-107G) */\n\n/* ===== Wave 38C: Universal Rich Floating Tooltip System (Obsidian & Alabaster WCAG AAA) ===== */\n.cgs-tooltip-card {\n  position: fixed;\n  top: -9999px;\n  left: -9999px;\n  z-index: var(--z-tooltip, 9500);\n  max-width: min(300px, calc(100vw - 76px));\n  min-width: 110px;\n  padding: 8px 11px;\n  border-radius: 9px;\n  background: rgba(15, 17, 23, 0.96);\n  color: #f4f5f7;\n  border: 1px solid rgba(255, 255, 255, 0.18);\n  box-shadow:\n    0 14px 36px rgba(0, 0, 0, 0.68),\n    0 2px 6px rgba(0, 0, 0, 0.42),\n    inset 0 1px 0 rgba(255, 255, 255, 0.14);\n  backdrop-filter: blur(18px) saturate(165%);\n  -webkit-backdrop-filter: blur(18px) saturate(165%);\n  pointer-events: none;\n  opacity: 0;\n  transform: translateY(3px) scale(0.985);\n  transition: opacity 140ms cubic-bezier(0.22, 1, 0.36, 1), transform 140ms cubic-bezier(0.22, 1, 0.36, 1);\n  font-family: var(--font-sans, var(--sans, system-ui, -apple-system, sans-serif));\n  font-size: 12px;\n  line-height: 1.4;\n  text-align: left;\n  display: flex;\n  flex-direction: column;\n  gap: 4px;\n}\n\n.cgs-tooltip-card[data-placement='top'] {\n  transform: translateY(-3px) scale(0.985);\n}\n\n.cgs-tooltip-card.is-measuring {\n  visibility: hidden;\n  opacity: 0;\n  transition: none;\n}\n\n.cgs-tooltip-card.visible {\n  opacity: 1;\n  transform: translateY(0) scale(1);\n}\n\n/* Text long enough to read or select stays open under the pointer (WCAG 1.4.13). */\n.cgs-tooltip-card.visible.has-text {\n  pointer-events: auto;\n}\n\n[data-reduced-motion='true'] .cgs-tooltip-card {\n  transition: none !important;\n  transform: none !important;\n}\n\n@media (prefers-reduced-motion: reduce) {\n  .cgs-tooltip-card {\n    transition: none !important;\n    transform: none !important;\n  }\n}\n\n\n[data-theme='light'] .cgs-tooltip-card {\n  background: rgba(254, 254, 251, 0.98);\n  color: #111318;\n  border: 1px solid rgba(17, 19, 24, 0.22);\n  box-shadow:\n    0 14px 34px rgba(15, 18, 26, 0.18),\n    0 2px 6px rgba(15, 18, 26, 0.08),\n    inset 0 1px 0 rgba(255, 255, 255, 0.98);\n}\n\n.cgs-tip-head {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 10px;\n}\n\n.cgs-tip-head[hidden] {\n  display: none !important;\n}\n\n.cgs-tip-title {\n  font-size: 12.5px;\n  font-weight: 600;\n  letter-spacing: -0.01em;\n  color: #ffffff;\n  line-height: 1.3;\n}\n\n[data-theme='light'] .cgs-tip-title {\n  color: #090a0d;\n}\n\n.cgs-tip-kbd {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  min-width: 20px;\n  height: 18px;\n  padding: 0 5px;\n  border-radius: 4px;\n  font-family: var(--font-mono, var(--mono, ui-monospace, 'SF Mono', Menlo, monospace));\n  font-size: 10.5px;\n  font-weight: 600;\n  line-height: 1;\n  color: #f2cf80;\n  background: rgba(217, 164, 65, 0.18);\n  border: 1px solid rgba(217, 164, 65, 0.44);\n  white-space: nowrap;\n  flex-shrink: 0;\n}\n\n[data-theme='light'] .cgs-tip-kbd {\n  color: #5c3b00;\n  background: rgba(154, 101, 8, 0.13);\n  border-color: rgba(154, 101, 8, 0.44);\n}\n\n.cgs-tip-body {\n  font-size: 12px;\n  font-weight: 420;\n  color: #d4d8e2;\n  line-height: 1.4;\n  white-space: pre-line;\n}\n\n[data-theme='light'] .cgs-tip-body {\n  color: #272b34;\n}\n\n.cgs-tip-physics {\n  margin-top: 2px;\n  padding-top: 5px;\n  border-top: 1px solid rgba(255, 255, 255, 0.12);\n  font-family: var(--font-math-serif, 'STIX Two Math', 'Cambria Math', 'Times New Roman', Georgia, serif);\n  font-size: 11.5px;\n  color: #f2cf80;\n  line-height: 1.35;\n  letter-spacing: 0.01em;\n}\n\n[data-theme='light'] .cgs-tip-physics {\n  border-top-color: rgba(17, 19, 24, 0.14);\n  color: #6b4500;\n}\n.cgs-math {\n  font-variant-numeric: tabular-nums;\n}\n.cgs-math .cgs-var {\n  font-family: var(--font-math-serif, 'STIX Two Math', 'Cambria Math', 'Times New Roman', Georgia, serif);\n  font-style: italic;\n  font-weight: inherit;\n  padding-right: 0.04em;\n}\n.cgs-math sub,\n.cgs-math sup {\n  font-size: 0.72em;\n  line-height: 0;\n  position: relative;\n  vertical-align: baseline;\n  font-style: normal;\n  font-family: var(--font-sans, var(--sans, system-ui, -apple-system, sans-serif));\n}\n.cgs-math sup { top: -0.42em; }\n.cgs-math sub { top: 0.25em; }\n.cgs-math sub sub { font-size: 0.84em; top: 0.18em; }\n.cgs-math .cgs-supsub {\n  display: inline-flex;\n  flex-direction: column;\n  align-items: flex-start;\n  vertical-align: baseline;\n  line-height: 0;\n  margin-left: 0.03em;\n}\n.cgs-math .cgs-supsub sup,\n.cgs-math .cgs-supsub sub {\n  position: relative;\n  display: block;\n  line-height: 0.82;\n  top: 0;\n}\n.cgs-math .cgs-supsub sup { transform: translateY(-0.34em); }\n.cgs-math .cgs-supsub sub { transform: translateY(0.18em); }\nbody[data-math-mode='plain'] .cgs-math {\n  font-family: var(--font-mono, var(--mono, ui-monospace, 'SF Mono', Menlo, monospace));\n}\nbody[data-math-mode='plain'] .cgs-math .cgs-var {\n  font-family: var(--font-mono, var(--mono, ui-monospace, 'SF Mono', Menlo, monospace));\n  font-style: normal;\n  padding-right: 0;\n}\nbody[data-math-mode='plain'] .cgs-math sub,\nbody[data-math-mode='plain'] .cgs-math sup {\n  font-family: var(--font-mono, var(--mono, ui-monospace, 'SF Mono', Menlo, monospace));\n  font-size: 0.78em;\n}\n";
    if (typeof document !== "undefined" && document.head && !document.getElementById(STYLE_ID)) {
      const style = document.createElement("style");
      style.id = STYLE_ID;
      style.textContent = CSS_TEXT;
      document.head.appendChild(style);
    }
    unified_tooltip_default = CSS_TEXT;
  }
});

// src/lib/standaloneTooltipSettings.ts
var STORAGE_KEY = "cgs_studio_settings_v1";
var MAX_TOOLTIP_DELAY_MS = 1e4;
var MAX_STORAGE_BYTES = 1048576;
var DEFAULTS = Object.freeze({
  tooltipsEnabled: true,
  tooltipDelayMs: 350,
  tooltipShowShortcuts: true,
  tooltipShowPhysics: false,
  tooltipShowDetails: false,
  reducedMotion: false,
  mathTypography: "latex"
});
function readOwnProp(obj, key) {
  try {
    return Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : void 0;
  } catch {
    return void 0;
  }
}
function parseSettingsJson(raw) {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > MAX_STORAGE_BYTES) {
    return null;
  }
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}
function readInitialSettings() {
  const next = { ...DEFAULTS };
  try {
    const storage = typeof localStorage !== "undefined" ? localStorage : null;
    if (storage && typeof storage.getItem === "function") {
      const parsed = parseSettingsJson(storage.getItem(STORAGE_KEY));
      if (parsed !== null) {
        applyPatchObject(next, parsed);
      }
    }
  } catch {
  }
  try {
    const search = typeof location !== "undefined" ? location?.search : void 0;
    if (typeof search === "string") {
      const param = new URLSearchParams(search).get("tooltips");
      if (param === "0" || param === "false") {
        next.tooltipsEnabled = false;
      } else if (param === "1" || param === "true") {
        next.tooltipsEnabled = true;
      }
    }
  } catch {
  }
  return next;
}
function applyPatchObject(target, patch) {
  const changed = /* @__PURE__ */ new Set();
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) return changed;
  const p = patch;
  const tooltipsEnabled = readOwnProp(p, "tooltipsEnabled");
  if (typeof tooltipsEnabled === "boolean" && tooltipsEnabled !== target.tooltipsEnabled) {
    target.tooltipsEnabled = tooltipsEnabled;
    changed.add("tooltipsEnabled");
  }
  const tooltipDelayMs = readOwnProp(p, "tooltipDelayMs");
  if (typeof tooltipDelayMs === "number" && Number.isFinite(tooltipDelayMs) && tooltipDelayMs >= 0 && tooltipDelayMs <= MAX_TOOLTIP_DELAY_MS && tooltipDelayMs !== target.tooltipDelayMs) {
    target.tooltipDelayMs = tooltipDelayMs;
    changed.add("tooltipDelayMs");
  }
  const tooltipShowShortcuts = readOwnProp(p, "tooltipShowShortcuts");
  if (typeof tooltipShowShortcuts === "boolean" && tooltipShowShortcuts !== target.tooltipShowShortcuts) {
    target.tooltipShowShortcuts = tooltipShowShortcuts;
    changed.add("tooltipShowShortcuts");
  }
  const tooltipShowPhysics = readOwnProp(p, "tooltipShowPhysics");
  if (typeof tooltipShowPhysics === "boolean" && tooltipShowPhysics !== target.tooltipShowPhysics) {
    target.tooltipShowPhysics = tooltipShowPhysics;
    changed.add("tooltipShowPhysics");
  }
  const tooltipShowDetails = readOwnProp(p, "tooltipShowDetails");
  if (typeof tooltipShowDetails === "boolean" && tooltipShowDetails !== target.tooltipShowDetails) {
    target.tooltipShowDetails = tooltipShowDetails;
    changed.add("tooltipShowDetails");
  }
  const reducedMotion = readOwnProp(p, "reducedMotion");
  if (typeof reducedMotion === "boolean" && reducedMotion !== target.reducedMotion) {
    target.reducedMotion = reducedMotion;
    changed.add("reducedMotion");
  }
  const mathTypography = readOwnProp(p, "mathTypography");
  if ((mathTypography === "plain" || mathTypography === "latex") && mathTypography !== target.mathTypography) {
    target.mathTypography = mathTypography;
    changed.add("mathTypography");
  }
  return changed;
}
function syncDomSettingsAttributes(settings) {
  try {
    if (typeof document === "undefined") return;
    const apply = (el) => {
      if (!el || !el.dataset) return;
      el.dataset.tooltipsEnabled = String(settings.tooltipsEnabled);
      el.dataset.reducedMotion = String(settings.reducedMotion);
      el.dataset.mathMode = settings.mathTypography;
    };
    apply(document.documentElement);
    apply(document.body);
  } catch {
  }
}
function isAllowedSyncOrigin(origin) {
  if (typeof origin !== "string") return false;
  try {
    if (typeof window === "undefined" || !window.location) return false;
    const expected = window.location.origin;
    const host = window.location.hostname;
    const isLoopback = host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]";
    const isTauriParent = isLoopback && (origin === "tauri://localhost" || origin === "http://tauri.localhost" || origin === "https://tauri.localhost");
    return expected === "null" ? origin === "null" : origin === expected || isTauriParent;
  } catch {
    return false;
  }
}
var StandaloneTooltipSettingsStore = class {
  current = readInitialSettings();
  listeners = /* @__PURE__ */ new Set();
  bridgeAttached = false;
  ensureBridge() {
    if (this.bridgeAttached) return;
    let win;
    try {
      win = typeof window !== "undefined" ? window : void 0;
    } catch {
      return;
    }
    if (!win) return;
    this.bridgeAttached = true;
    syncDomSettingsAttributes(this.current);
    try {
      if (typeof document !== "undefined" && !document.body && typeof document.addEventListener === "function") {
        document.addEventListener(
          "DOMContentLoaded",
          () => syncDomSettingsAttributes(this.current),
          { once: true }
        );
      }
    } catch {
    }
    try {
      if (typeof win.addEventListener === "function") {
        win.addEventListener("message", (ev) => {
          try {
            const msgEv = ev;
            if (msgEv.source && msgEv.source !== win.parent && msgEv.source !== win) return;
            if (!isAllowedSyncOrigin(msgEv.origin)) return;
            const msg = msgEv.data;
            if (msg && typeof msg === "object" && !Array.isArray(msg) && readOwnProp(msg, "type") === "cgs-settings-sync") {
              this.update(msg);
            }
          } catch {
          }
        });
        win.addEventListener("storage", (ev) => {
          try {
            const storageEv = ev;
            if (storageEv.key !== STORAGE_KEY) return;
            const parsed = parseSettingsJson(storageEv.newValue);
            if (parsed !== null) {
              this.update(parsed);
            }
          } catch {
          }
        });
      }
    } catch {
    }
  }
  get() {
    this.ensureBridge();
    return { ...this.current };
  }
  update(patch) {
    this.ensureBridge();
    const changed = applyPatchObject(this.current, patch);
    syncDomSettingsAttributes(this.current);
    if (changed.size === 0) return;
    const snap = { ...this.current };
    for (const listener of this.listeners) {
      try {
        listener(snap, changed);
      } catch {
      }
    }
  }
  subscribe(listener) {
    this.ensureBridge();
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
};
var STORE_KEY = /* @__PURE__ */ Symbol.for("cgs.unifiedTooltip.standaloneSettings");
var standaloneTooltipSettings = globalThis[STORE_KEY] ??= new StandaloneTooltipSettingsStore();
var settingsStore = standaloneTooltipSettings;
function applyStandaloneTooltipSettings(patch) {
  standaloneTooltipSettings.update(patch);
}

// src/utils/mathFormat.ts
var MINUS = "\u2212";
var TIMES = "\xD7";
var STAR = "\u2605";
var SUN = "\u2299";
var THIN_SPACE = "\u2009";
function escapeMathHtml(raw) {
  return String(raw ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
var SUPERSCRIPT_MAP = {
  "\u2070": "0",
  "\xB9": "1",
  "\xB2": "2",
  "\xB3": "3",
  "\u2074": "4",
  "\u2075": "5",
  "\u2076": "6",
  "\u2077": "7",
  "\u2078": "8",
  "\u2079": "9",
  "\u207A": "+",
  "\u207B": MINUS,
  "\u02D9": "."
};
var SUBSCRIPT_MAP = {
  "\u2080": "0",
  "\u2081": "1",
  "\u2082": "2",
  "\u2083": "3",
  "\u2084": "4",
  "\u2085": "5",
  "\u2086": "6",
  "\u2087": "7",
  "\u2088": "8",
  "\u2089": "9"
};
function decodeUnicodeSup(s) {
  let out = "";
  for (const ch of s) {
    out += SUPERSCRIPT_MAP[ch] ?? ch;
  }
  return out;
}
function decodeUnicodeSub(s) {
  let out = "";
  for (const ch of s) {
    out += SUBSCRIPT_MAP[ch] ?? ch;
  }
  return out;
}
function v(sym) {
  return `<var class="cgs-var">${sym}</var>`;
}
function normalizeMinus(s) {
  return s.replace(/-/g, MINUS);
}
function formatEscapedLatexBody(rawEscaped) {
  let s = rawEscaped.trim();
  if (!s) return "";
  s = s.replace(/\\(?:left|right)\b\s*/g, "");
  s = s.replace(/\\,/g, THIN_SPACE);
  s = s.replace(/\\;/g, " ");
  s = s.replace(/\\:/g, " ");
  s = s.replace(/\\!/g, "");
  s = s.replace(/\\\s/g, " ");
  s = s.replace(/\\quad\b/g, "  ");
  s = s.replace(/\\qquad\b/g, "   ");
  const romanTokens = [];
  const stashRoman = (inner) => {
    const clean = inner.replace(/\\,/g, THIN_SPACE).replace(/\\;/g, " ").replace(/\\ /g, " ");
    const idx = romanTokens.length;
    romanTokens.push(clean);
    return `\uE000R${idx}\uE001`;
  };
  s = s.replace(/\\(?:mathrm|text|textrm|operatorname)\{([^{}]*)\}/g, (_, inner) => stashRoman(inner));
  s = s.replace(/([_^])\{\\rm\s+([^{}]*)\}/g, (_, op, inner) => `${op}{${stashRoman(inner)}}`);
  s = s.replace(/\{\\rm\s+([^{}]*)\}/g, (_, inner) => stashRoman(inner));
  s = s.replace(/\\rm\s+([A-Za-z0-9,./+-]+)/g, (_, inner) => stashRoman(inner));
  s = s.replace(/\\dot\{M\}/g, "\u1E40");
  s = s.replace(/\\dot\{([A-Za-z])\}/g, "$1\u0307");
  s = s.replace(/\\bar\{([A-Za-z])\}/g, "$1\u0304");
  s = s.replace(/\\hat\{([A-Za-z])\}/g, "$1\u0302");
  s = s.replace(/\\vec\{([A-Za-z])\}/g, "$1\u20D7");
  s = s.replace(/\\frac\{([^{}]+)\}\{([^{}]+)\}/g, "($1)/($2)");
  s = s.replace(/\\(log|ln|exp|sin|cos|tan|min|max|det|lim)(?![A-Za-z])/g, (_, fn) => stashRoman(fn));
  const LATEX_SYMBOLS = [
    [/\\Delta(?![A-Za-z])/g, "\u0394"],
    [/\\Sigma(?![A-Za-z])/g, "\u03A3"],
    [/\\Omega(?![A-Za-z])/g, "\u03A9"],
    [/\\Lambda(?![A-Za-z])/g, "\u039B"],
    [/\\Gamma(?![A-Za-z])/g, "\u0393"],
    [/\\Theta(?![A-Za-z])/g, "\u0398"],
    [/\\Phi(?![A-Za-z])/g, "\u03A6"],
    [/\\Psi(?![A-Za-z])/g, "\u03A8"],
    [/\\Pi(?![A-Za-z])/g, "\u03A0"],
    [/\\alpha(?![A-Za-z])/g, "\u03B1"],
    [/\\beta(?![A-Za-z])/g, "\u03B2"],
    [/\\gamma(?![A-Za-z])/g, "\u03B3"],
    [/\\delta(?![A-Za-z])/g, "\u03B4"],
    [/\\varepsilon(?![A-Za-z])/g, "\u03B5"],
    [/\\epsilon(?![A-Za-z])/g, "\u03B5"],
    [/\\zeta(?![A-Za-z])/g, "\u03B6"],
    [/\\eta(?![A-Za-z])/g, "\u03B7"],
    [/\\theta(?![A-Za-z])/g, "\u03B8"],
    [/\\iota(?![A-Za-z])/g, "\u03B9"],
    [/\\kappa(?![A-Za-z])/g, "\u03BA"],
    [/\\lambda(?![A-Za-z])/g, "\u03BB"],
    [/\\mu(?![A-Za-z])/g, "\u03BC"],
    [/\\nu(?![A-Za-z])/g, "\u03BD"],
    [/\\xi(?![A-Za-z])/g, "\u03BE"],
    [/\\pi(?![A-Za-z])/g, "\u03C0"],
    [/\\rho(?![A-Za-z])/g, "\u03C1"],
    [/\\sigma(?![A-Za-z])/g, "\u03C3"],
    [/\\tau(?![A-Za-z])/g, "\u03C4"],
    [/\\varphi(?![A-Za-z])/g, "\u03C6"],
    [/\\phi(?![A-Za-z])/g, "\u03C6"],
    [/\\chi(?![A-Za-z])/g, "\u03C7"],
    [/\\psi(?![A-Za-z])/g, "\u03C8"],
    [/\\omega(?![A-Za-z])/g, "\u03C9"],
    [/\\odot(?![A-Za-z])/g, SUN],
    [/\\star(?![A-Za-z])/g, STAR],
    [/\\ast(?![A-Za-z])/g, STAR],
    [/\\times(?![A-Za-z])/g, TIMES],
    [/\\cdot(?![A-Za-z])/g, THIN_SPACE],
    [/\\approx(?![A-Za-z])/g, "\u2248"],
    [/\\simeq(?![A-Za-z])/g, "\u2243"],
    [/\\sim(?![A-Za-z])/g, "\u223C"],
    [/\\pm(?![A-Za-z])/g, "\xB1"],
    [/\\mp(?![A-Za-z])/g, "\u2213"],
    [/\\leq(?![A-Za-z])/g, "\u2264"],
    [/\\le(?![A-Za-z])/g, "\u2264"],
    [/\\geq(?![A-Za-z])/g, "\u2265"],
    [/\\ge(?![A-Za-z])/g, "\u2265"],
    [/\\neq(?![A-Za-z])/g, "\u2260"],
    [/\\ne(?![A-Za-z])/g, "\u2260"],
    [/\\ll(?![A-Za-z])/g, "\u226A"],
    [/\\gg(?![A-Za-z])/g, "\u226B"],
    [/\\propto(?![A-Za-z])/g, "\u221D"],
    [/\\infty(?![A-Za-z])/g, "\u221E"],
    [/\\to(?![A-Za-z])/g, "\u2192"],
    [/\\rightarrow(?![A-Za-z])/g, "\u2192"],
    [/\\leftarrow(?![A-Za-z])/g, "\u2190"],
    [/\\leftrightarrow(?![A-Za-z])/g, "\u2194"],
    [/\\AA(?![A-Za-z])/g, "\xC5"],
    [/\\angstrom(?![A-Za-z])/g, "\xC5"],
    [/\\circ(?![A-Za-z])/g, "\xB0"],
    [/\\degree(?![A-Za-z])/g, "\xB0"],
    [/\\partial(?![A-Za-z])/g, "\u2202"],
    [/\\nabla(?![A-Za-z])/g, "\u2207"],
    [/\\%/g, "%"]
  ];
  for (const [re, rep] of LATEX_SYMBOLS) {
    s = s.replace(re, rep);
  }
  s = s.replace(
    /\^(\{[^{}]+\}|[A-Za-z0-9α-ωΑ-Ω★⊙±−+-])_(\{[^{}]+\}|[A-Za-z0-9α-ωΑ-Ω★⊙±−+-])/g,
    (_, supRaw, subRaw) => {
      const sup = normalizeMinus(supRaw.startsWith("{") ? supRaw.slice(1, -1) : supRaw);
      const sub = normalizeMinus(subRaw.startsWith("{") ? subRaw.slice(1, -1) : subRaw);
      return `<span class="cgs-supsub"><sup>${sup}</sup><sub>${sub}</sub></span>`;
    }
  );
  s = s.replace(
    /_(\{[^{}]+\}|[A-Za-z0-9α-ωΑ-Ω★⊙±−+-])\^(\{[^{}]+\}|[A-Za-z0-9α-ωΑ-Ω★⊙±−+-])/g,
    (_, subRaw, supRaw) => {
      const sup = normalizeMinus(supRaw.startsWith("{") ? supRaw.slice(1, -1) : supRaw);
      const sub = normalizeMinus(subRaw.startsWith("{") ? subRaw.slice(1, -1) : subRaw);
      return `<span class="cgs-supsub"><sup>${sup}</sup><sub>${sub}</sub></span>`;
    }
  );
  s = s.replace(/\^\{([^{}]+)\}/g, (_, inner) => `<sup>${normalizeMinus(inner)}</sup>`);
  s = s.replace(/\^(\uE000R\d+\uE001|[+-]?\d+(?:\.\d+)?|[A-Za-z★⊙☉*])/g, (_, inner) => `<sup>${normalizeMinus(inner)}</sup>`);
  s = s.replace(/_\{([^{}]+)\}/g, (_, inner) => `<sub>${inner.replace(/\*/g, STAR)}</sub>`);
  s = s.replace(/_(\uE000R\d+\uE001|[A-Za-z0-9α-ωΑ-Ω★⊙☉*]+)/g, (_, inner) => `<sub>${inner.replace(/\*/g, STAR)}</sub>`);
  const parts = s.split(/(<[^>]+>|\uE000R\d+\uE001)/g);
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (!p || p.startsWith("<") || p.startsWith("\uE000R")) continue;
    let t = p;
    t = t.replace(/[{}]/g, "");
    t = t.replace(/-/g, MINUS);
    t = t.replace(/(?<![A-Za-z0-9])([A-Za-zαβγδεζηθικλμνξπρστυφχψω])(?![A-Za-z0-9])/g, (m, ch) => {
      if (ch === "K" && /\d\s*$/.test(t.slice(0, t.indexOf(m)))) return ch;
      return v(ch);
    });
    parts[i] = t;
  }
  s = parts.join("");
  s = s.replace(/\uE000R(\d+)\uE001/g, (_, idxStr) => romanTokens[Number(idxStr)] ?? "");
  return `<span class="cgs-math">${s}</span>`;
}
function applyOnTextNodes(html, transform) {
  const parts = html.split(/(<[^>]+>)/g);
  let insideSubOrSup = 0;
  for (let i = 0; i < parts.length; i++) {
    const seg = parts[i];
    if (!seg) continue;
    if (seg.startsWith("<")) {
      if (/^<(?:sub|sup|var|code)\b/i.test(seg)) insideSubOrSup++;
      else if (/^<\/(?:sub|sup|var|code)>/i.test(seg)) insideSubOrSup = Math.max(0, insideSubOrSup - 1);
      continue;
    }
    if (insideSubOrSup > 0) continue;
    parts[i] = transform(seg);
  }
  return parts.join("");
}
function formatAstrophysicsEscaped(escaped) {
  let out = escaped;
  out = out.replace(/\$\$([^$]+?)\$\$/g, (_, body) => formatEscapedLatexBody(body));
  out = out.replace(/(?<!\\)\$([^\s$](?:[^$]*?[^\s$])?)\$/g, (_, body) => {
    if (/^\d+(?:[.,]\d+)?$/.test(body.trim())) return `$${body}$`;
    return formatEscapedLatexBody(body);
  });
  const TOKEN_RULES = [
    // Stacked chi^2_nu / chi2_nu / χ²_ν and bare chi^2
    [/\b(?:chi\^2_nu|chi2_nu|chi\^2_ν)\b|(?:χ²_ν|χ\^2_ν|χ\^2_nu)/g, `${v("\u03C7")}<span class="cgs-supsub"><sup>2</sup><sub>\u03BD</sub></span>`],
    [/\bchi\^2\b|χ\^2|χ²/g, `${v("\u03C7")}<sup>2</sup>`],
    // Column density expressions: log10 N(OVI) / log_10 N(O VI) / log N(OVI) / logN
    [/\blog(?:_\{?10\}?|10|₁₀)\s*N\(([^)]+)\)/g, (_m, inner) => {
      const ion = formatIonSpacing(inner);
      return `log<sub>10</sub> ${v("N")}(${ion})`;
    }],
    [/\blog\s*N\(([^)]+)\)/g, (_m, inner) => {
      const ion = formatIonSpacing(inner);
      return `log ${v("N")}(${ion})`;
    }],
    [/\blog(?:_\{?10\}?|10|₁₀)\s+N\b/g, `log<sub>10</sub> ${v("N")}`],
    [/\blog(?:_\{?10\}?|10|₁₀)\s+T\b/g, `log<sub>10</sub> ${v("T")}`],
    [/\blog(?:_\{?10\}?|10|₁₀)\s+Z\b/g, `log<sub>10</sub> ${v("Z")}`],
    [/\blog(?:_\{?10\}?|10|₁₀)\b/g, "log<sub>10</sub>"],
    [/\blogN\b/g, `log ${v("N")}`],
    [/\blog\s+N\b/g, `log ${v("N")}`],
    [/\blog\s+T\b/g, `log ${v("T")}`],
    [/\blog\s+Z\b/g, `log ${v("Z")}`],
    // Solar mass & metallicity units (handle both U+2299 ⊙ and U+2609 ☉)
    [/\b(?:M_sun|Msun|M_[⊙☉])\/(Gyr|Myr|yr)\b|M[⊙☉]\/(Gyr|Myr|yr)\b/g, (_m, u1, u2) => `M<sub>${SUN}</sub> ${u1 || u2}<sup>${MINUS}1</sup>`],
    [/\b(?:M_sun|Msun|M_[⊙☉])\b|M[⊙☉]/g, `M<sub>${SUN}</sub>`],
    [/\b(?:Z_sun|Zsun|Z_[⊙☉])\b|Z[⊙☉]/g, `Z<sub>${SUN}</sub>`],
    [/\b(?:L_sun|Lsun|L_[⊙☉])\b|L[⊙☉]/g, `L<sub>${SUN}</sub>`],
    // Stellar mass & halo mass / radii
    [/\bM_(?:1\/2,\*|half,\*)(?![A-Za-z0-9])/g, `${v("M")}<sub>1/2,${STAR}</sub>`],
    [/\bR_\{?1\/2,\*\}?(?![A-Za-z0-9])/g, `${v("R")}<sub>1/2,${STAR}</sub>`],
    [/\bM_\{?halo\}?\b/g, `${v("M")}<sub>halo</sub>`],
    [/\bM_\{?vir\}?\b/g, `${v("M")}<sub>vir</sub>`],
    [/\bR_\{?vir\}?\b/g, `${v("R")}<sub>vir</sub>`],
    [/\bM_(?:200c|200)\b|\bM200c\b|M₂₀₀c/g, `${v("M")}<sub>200c</sub>`],
    [/\bM200\b|M₂₀₀/g, `${v("M")}<sub>200</sub>`],
    [/\bR_(?:200c|200)\b|\bR200c\b|R₂₀₀c/g, `${v("R")}<sub>200c</sub>`],
    [/\bR200\b|R₂₀₀/g, `${v("R")}<sub>200</sub>`],
    [/\bR_?500c\b|R₅₀₀c/g, `${v("R")}<sub>500c</sub>`],
    [/\bR_?500\b|R₅₀₀/g, `${v("R")}<sub>500</sub>`],
    [/\bM_?500c\b|M₅₀₀c/g, `${v("M")}<sub>500c</sub>`],
    [/\bM_?500\b|M₅₀₀/g, `${v("M")}<sub>500</sub>`],
    [/\bY_?500\b/g, `${v("Y")}<sub>500</sub>`],
    [/\bM_\*|\bM\*(?![A-Za-z0-9])|M★/g, `${v("M")}<sub>${STAR}</sub>`],
    [/\bj_\*|\bj\*(?![A-Za-z0-9])|j★/g, `${v("j")}<sub>${STAR}</sub>`],
    [/\bj_z\b/g, `${v("j")}<sub>z</sub>`],
    [/\bj_circ\b/g, `${v("j")}<sub>circ</sub>`],
    // Cooling / free-fall / lookback timescales
    [/\bt_\{?cool,0\}?\b|\btcool,0\b/g, `${v("t")}<sub>cool,0</sub>`],
    [/\bt_\{?cool\}?\b|\btcool\b/g, `${v("t")}<sub>cool</sub>`],
    [/\bt_\{?ff\}?\b|\btff\b/g, `${v("t")}<sub>ff</sub>`],
    [/\bt_c\b|\btc(?=\/t_?ff)/g, `${v("t")}<sub>c</sub>`],
    [/\bt_\{?lb\}?\b/g, `${v("t")}<sub>lb</sub>`],
    [/\btau_\{?dep\}?\b|τ_dep/g, `${v("\u03C4")}<sub>dep</sub>`],
    // Densities, temperatures, entropies, luminosities
    [/\bn_H\b|\bnH\b/g, `${v("n")}<sub>H</sub>`],
    [/\bN_\{?HI\}?\b/g, `${v("N")}<sub>HI</sub>`],
    [/\bN_\{?H2\}?\b|N_H₂/g, `${v("N")}<sub>H<sub>2</sub></sub>`],
    [/\bN_\{?AOD\}?\b/g, `${v("N")}<sub>AOD</sub>`],
    [/\bN_H\b/g, `${v("N")}<sub>H</sub>`],
    [/\bx_\{?HI\}?\b/g, `${v("x")}<sub>HI</sub>`],
    [/\bF_\{?CR\}?\b/g, `${v("F")}<sub>CR</sub>`],
    [/\bn_e,0\b/g, `${v("n")}<sub>e,0</sub>`],
    [/\bn_e\b|\bne\b(?=\s*[\[\(=&,\/]|$)/g, `${v("n")}<sub>e</sub>`],
    [/\bM_\{?Z,([A-Za-z]+)\}?\b/g, (_m, sub) => `${v("M")}<sub>Z,${sub}</sub>`],
    [/\bO_CC\b/g, "O<sub>CC</sub>"],
    [/\bFe_Ia\b/g, "Fe<sub>Ia</sub>"],
    [/\bN_AGB\b/g, "N<sub>AGB</sub>"],
    [/\bL_X\b/g, `${v("L")}<sub>X</sub>`],
    [/\bL_bol\b/g, `${v("L")}<sub>bol</sub>`],
    [/\bT_sl\b/g, `${v("T")}<sub>sl</sub>`],
    [/\bT_mw\b/g, `${v("T")}<sub>mw</sub>`],
    [/\bT_vir\b/g, `${v("T")}<sub>vir</sub>`],
    [/\bT_B\b/g, `${v("T")}<sub>B</sub>`],
    [/\bK_0\b|\bK0\b/g, `${v("K")}<sub>0</sub>`],
    [/\bk_B\b|\bkB\b/g, `${v("k")}<sub>B</sub>`],
    [/\bH_0\b|H₀/g, `${v("H")}<sub>0</sub>`],
    [/(?:Ω_m|Ωm|\bOmega_m)\b/g, "\u03A9<sub>m</sub>"],
    [/(?:Ω_b|Ωb|\bOmega_b)\b/g, "\u03A9<sub>b</sub>"],
    [/(?:Ω_Λ|\bOmega_Lambda)\b/g, "\u03A9<sub>\u039B</sub>"],
    [/(?:σ_8|\bsigma_8)\b/g, `${v("\u03C3")}<sub>8</sub>`],
    [/(?:τ_V|\btau_V)\b/g, `${v("\u03C4")}<sub>V</sub>`],
    [/\bf_\{?esc\}?\b/g, `${v("f")}<sub>esc</sub>`],
    [/\bp_0\b|p₀/g, `${v("p")}<sub>0</sub>`],
    // Pressures, stripping, cavities, energies
    [/\bP_\{?th\}?\b|\bPth\b/g, `${v("P")}<sub>th</sub>`],
    [/\bP_B\b/g, `${v("P")}<sub>B</sub>`],
    [/\bP_\{?ram\}?\b/g, `${v("P")}<sub>ram</sub>`],
    [/\bP_\{?rest\}?\b/g, `${v("P")}<sub>rest</sub>`],
    [/\bP_\{?cav\}?\b/g, `${v("P")}<sub>cav</sub>`],
    [/\bE_\{?kin\}?\b/g, `${v("E")}<sub>kin</sub>`],
    [/\bE_\{?therm\}?\b|\bE_\{?th\}?\b/g, `${v("E")}<sub>th</sub>`],
    [/\bE_\{?cav\}?\b/g, `${v("E")}<sub>cav</sub>`],
    [/\bE_\{?diss\}?\b/g, `${v("E")}<sub>diss</sub>`],
    [/\bdE_\{?diss\}?\b/g, `d${v("E")}<sub>diss</sub>`],
    [/\bR_\{?strip\}?\b/g, `${v("R")}<sub>strip</sub>`],
    [/\bf_\{?strip\}?\b/g, `${v("f")}<sub>strip</sub>`],
    [/\bR_\{?mol\}?\b/g, `${v("R")}<sub>mol</sub>`],
    [/\bR_\{?ap\}?\b/g, `${v("R")}<sub>ap</sub>`],
    [/\bR_\{?HI\}?\b/g, `${v("R")}<sub>HI</sub>`],
    [/\bR_\{?H2\}?\b/g, `${v("R")}<sub>H<sub>2</sub></sub>`],
    [/\bR_90\b/g, `${v("R")}<sub>90</sub>`],
    [/\bR_\{?cav\}?\b/g, `${v("R")}<sub>cav</sub>`],
    [/\br_c\b/g, `${v("r")}<sub>c</sub>`],
    [/\bc_s\b/g, `${v("c")}<sub>s</sub>`],
    [/\bt_\{?cs\}?\b/g, `${v("t")}<sub>cs</sub>`],
    [/\bt_\{?age\}?\b/g, `${v("t")}<sub>age</sub>`],
    [/\bS_X\b/g, `${v("S")}<sub>X</sub>`],
    [/\bS_beta\b/g, `${v("S")}<sub>\u03B2</sub>`],
    [/\bS_\{?int\}?\b/g, `${v("S")}<sub>int</sub>`],
    [/\bS_\{?nu\}?\b|S_ν/g, `${v("S")}<sub>\u03BD</sub>`],
    // Broadening & hydrostatic bias
    [/\bb_\{?nt\}?\b/g, `${v("b")}<sub>nt</sub>`],
    [/\bb_\{?HSE\}?\b/g, `${v("b")}<sub>HSE</sub>`],
    [/\bb_\{?th\}?\b/g, `${v("b")}<sub>th</sub>`],
    [/\bb_\{?eff\}?\b/g, `${v("b")}<sub>eff</sub>`],
    // Velocities & HI 21 cm kinematics
    [/\bv_\{?los\}?\b|\bvlos\b/g, `${v("v")}<sub>los</sub>`],
    [/\bv_\{?bulk\}?\b/g, `${v("v")}<sub>bulk</sub>`],
    [/\bv_\{?rot,\*\}?\b|v_rot,\*/g, `${v("v")}<sub>rot,${STAR}</sub>`],
    [/\bv_\{?rot,gas\}?\b/g, `${v("v")}<sub>rot,gas</sub>`],
    [/\bv_\{?rot\}?\b/g, `${v("v")}<sub>rot</sub>`],
    [/\bv_\{?circ\}?\b/g, `${v("v")}<sub>circ</sub>`],
    [/\bv_\{?max\}?\b/g, `${v("v")}<sub>max</sub>`],
    [/\bv_\{?rel\}?\b/g, `${v("v")}<sub>rel</sub>`],
    [/\bv_\{?esc\}?\b/g, `${v("v")}<sub>esc</sub>`],
    [/\bv_\{?vir\}?\b/g, `${v("v")}<sub>vir</sub>`],
    [/\bv_\{?cen\}?\b/g, `${v("v")}<sub>cen</sub>`],
    [/\bv_s\b/g, `${v("v")}<sub>s</sub>`],
    [/\bv_\{?phi\}?\b|\bvphi\b|v_φ/g, `${v("v")}<sub>\u03C6</sub>`],
    [/\bv_r\b|\bvr\b(?=\s*[\[\(=,\/]|$)/g, `${v("v")}<sub>r</sub>`],
    [/\bV_\{?flat\}?\b/g, `${v("V")}<sub>flat</sub>`],
    [/\bW_?50\b/g, `${v("W")}<sub>50</sub>`],
    [/\bW_?20\b/g, `${v("W")}<sub>20</sub>`],
    // Dispersions & surface densities
    [/\bsigma_\{?turb\}?\b|σ_turb/g, `${v("\u03C3")}<sub>turb</sub>`],
    [/\bsigma_\{?los\}?\b|\bsigmalos\b|σ_los/g, `${v("\u03C3")}<sub>los</sub>`],
    [/\bsigma_v\b|σ_v/g, `${v("\u03C3")}<sub>v</sub>`],
    [/\bsigma_\*|σ_\*/g, `${v("\u03C3")}<sub>${STAR}</sub>`],
    [/\bSigma_\{?SFR\}?\b|Σ_SFR/g, "\u03A3<sub>SFR</sub>"],
    [/\bSigma_\{?H2\}?\b|Σ_H2|Σ_H₂/g, "\u03A3<sub>H<sub>2</sub></sub>"],
    [/\bSigma_\{?HI\}?\b|Σ_HI/g, "\u03A3<sub>HI</sub>"],
    [/\bSigma_\{?gas\}?\b|Σ_gas/g, "\u03A3<sub>gas</sub>"],
    [/\bSigma_\*|Σ_\*/g, `\u03A3<sub>${STAR}</sub>`],
    // Masses & fractions
    [/\bM_\{?disk,gas\}?\b/g, `${v("M")}<sub>disk,gas</sub>`],
    [/\bM_\{?gas\}?\b/g, `${v("M")}<sub>gas</sub>`],
    [/\bM_\{?bar\}?\b/g, `${v("M")}<sub>bar</sub>`],
    [/\bM_\{?HI\}?\b/g, `${v("M")}<sub>HI</sub>`],
    [/\bM_\{?H2\}?\b|M_H₂/g, `${v("M")}<sub>H<sub>2</sub></sub>`],
    [/\bM_\{?BH\}?\b/g, `${v("M")}<sub>BH</sub>`],
    [/\bM_\{?s\}?\b/g, `${v("M")}<sub>s</sub>`],
    [/\bM_r\b/g, `${v("M")}<sub>r</sub>`],
    [/\bM_1\b|M₁/g, `${v("M")}<sub>1</sub>`],
    [/\bM_2\b|M₂/g, `${v("M")}<sub>2</sub>`],
    [/\bf_\{?gas,2\}?\b/g, `${v("f")}<sub>gas,2</sub>`],
    [/\bf_\{?pol\}?\b/g, `${v("f")}<sub>pol</sub>`],
    [/\bf_\{?H2\}?\b|f_H₂/g, `${v("f")}<sub>H<sub>2</sub></sub>`],
    [/\bf_\{?disk\}?\b/g, `${v("f")}<sub>disk</sub>`],
    [/\bf_\{?bulge\}?\b/g, `${v("f")}<sub>bulge</sub>`],
    [/\bf_\{?gas\}?\b/g, `${v("f")}<sub>gas</sub>`],
    [/\bf_\{?ion\}?\b/g, `${v("f")}<sub>ion</sub>`],
    [/\bf_\{?ex-situ\}?\b|\bf_exsitu\b/g, `${v("f")}<sub>ex-situ</sub>`],
    [/\bf_c\b/g, `${v("f")}<sub>c</sub>`],
    [/\bf_b\b/g, `${v("f")}<sub>b</sub>`],
    // Cool-core, SZ, morphology, environment
    [/\bkappa_\{?rot\}?\b|κ_rot/g, `${v("\u03BA")}<sub>rot</sub>`],
    [/\bc_\{?SB\}?\b/g, `${v("c")}<sub>SB</sub>`],
    [/\balpha_\{?SB\}?\b|α_SB/g, `${v("\u03B1")}<sub>SB</sub>`],
    [/\btau_\{?dep,H2\}?\b|τ_dep,H2/g, `${v("\u03C4")}<sub>dep,H<sub>2</sub></sub>`],
    [/\bDelta_\{?BTFR\}?\b|Δ_BTFR/g, "\u0394<sub>BTFR</sub>"],
    [/\bDelta\s*T_\{?kSZ\}?\b|\bdT_\{?kSZ\}?\b|ΔT_kSZ/g, `\u0394${v("T")}<sub>kSZ</sub>`],
    [/\bM_?20\b/g, `${v("M")}<sub>20</sub>`],
    [/\bR_e\b|\bR_E\b/g, `${v("R")}<sub>e</sub>`],
    [/\bR_p\b|\bR_P\b/g, `${v("R")}<sub>P</sub>`],
    [/\blambda_1\/2\/3\b|λ_1\/2\/3/g, `${v("\u03BB")}<sub>1/2/3</sub>`],
    [/\blambda_([123])\b|λ_([123])/g, (_m, d1, d2) => `${v("\u03BB")}<sub>${d1 || d2}</sub>`],
    [/\blambda_obs\b|λ_obs/g, `${v("\u03BB")}<sub>obs</sub>`],
    [/\blambda_rest\b|λ_rest/g, `${v("\u03BB")}<sub>rest</sub>`],
    [/\blambda_Edd\b|λ_Edd/g, `${v("\u03BB")}<sub>Edd</sub>`],
    [/\bdelta_5\b|δ_5/g, `${v("\u03B4")}<sub>5</sub>`],
    [/\bd_\{?skel\}?\b/g, `${v("d")}<sub>skel</sub>`],
    [/\bd_\{?node\}?\b/g, `${v("d")}<sub>node</sub>`],
    [/\bd_\{?minima\}?\b/g, `${v("d")}<sub>minima</sub>`],
    [/\bd_\{?saddle_1\}?\b/g, `${v("d")}<sub>saddle,1</sub>`],
    [/\bmu_r\b|μ_r/g, `${v("\u03BC")}<sub>r</sub>`],
    [/\bW_r\b/g, `${v("W")}<sub>r</sub>`],
    [/\bN_th\b/g, `${v("N")}<sub>th</sub>`],
    [/\bu_tail\b/g, `${v("u")}<sub>tail</sub>`],
    [/\bL_hat\b/g, `${v("L")}\u0302`],
    [/\bMdot\b/g, "\u1E40"],
    [/\bH2\b|H₂/g, "H<sub>2</sub>"],
    [/\bDelta\s+r\b|Δr/g, `\u0394${v("r")}`],
    [/\bDelta\s+v\b|Δv/g, `\u0394${v("v")}`],
    [/\bDelta\s+EW\b|ΔEW/g, "\u0394EW"],
    [/\bA_V\b/g, `${v("A")}<sub>V</sub>`],
    [/\bq_R\b|\bqR(?==)/g, `${v("q")}<sub>R</sub>`],
    // Powers of 10: 10^{...}, 10^-4, 10^11.0, 10¹¹.⁰
    [/\b10\^\{([^}]+)\}/g, (_m, exp) => `10<sup>${normalizeMinus(exp)}</sup>`],
    [/\b10\^([+-]?\d+(?:\.\d+)?)/g, (_m, exp) => `10<sup>${normalizeMinus(exp)}</sup>`],
    [/\b10([\u2070\u00b9\u00b2\u00b3\u2074-\u2079\u207a\u207b\u02d9.]+)/g, (_m, sup) => `10<sup>${decodeUnicodeSup(sup)}</sup>`],
    // Scientific 1e38 / 1e-4 standalone powers of 10
    [/(?<![A-Za-z0-9_.])1e([+-]?\d+)(?![A-Za-z0-9_.])/g, (_m, exp) => `10<sup>${normalizeMinus(exp.replace(/^\+/, ""))}</sup>`],
    // Compound slash units -> publication negative-exponent form
    [/\bkm\/s\b/g, `km s<sup>${MINUS}1</sup>`],
    [/\berg\/s\b/g, `erg s<sup>${MINUS}1</sup>`],
    [/\bdyn\/cm\^2\b|\bdyn\/cm²/g, `dyn cm<sup>${MINUS}2</sup>`],
    [/\berg\/cm\^3\b|\berg\/cm³/g, `erg cm<sup>${MINUS}3</sup>`],
    [/\brad\/m\^2\b|\brad\/m²/g, `rad m<sup>${MINUS}2</sup>`],
    // Units & numeric exponents: cm^-2, cm^-3, yr^-1, s^-1, m^-2, kpc^-2, pc^-2, arcmin^-2, R^2, 256^3, 128^2, 1s^2
    [
      /\b(cm|yr|Gyr|Myr|s|m|kpc|pc|Mpc|arcmin|arcsec|keV|erg|Hz|sr|deg|beam)\^\{?([+-]?\d+)\}?/g,
      (_m, unit, exp) => `${unit}<sup>${normalizeMinus(exp)}</sup>`
    ],
    [
      /\b(cm|yr|Gyr|Myr|s|m|kpc|pc|Mpc|arcmin|arcsec|keV|erg|Hz|sr|deg|beam)([\u2070\u00b9\u00b2\u00b3\u2074-\u2079\u207a\u207b]+)/g,
      (_m, unit, sup) => `${unit}<sup>${decodeUnicodeSup(sup)}</sup>`
    ],
    [/\bR\^2\b|R²/g, `${v("R")}<sup>2</sup>`],
    [/\b(\d+)\^(\d+)\b/g, (_m, base, exp) => `${base}<sup>${exp}</sup>`],
    [/\b(\d+)([\u00b2\u00b3])/g, (_m, base, sup) => `${base}<sup>${decodeUnicodeSup(sup)}</sup>`],
    [/\b1s\^2\b/g, "1s<sup>2</sup>"],
    // Greek words when written as standalone math words
    [/\bsigma\b/g, "\u03C3"],
    [/\bbeta\b(?=\s*=)/g, `${v("\u03B2")}`],
    [/\bgamma\b(?=\s*=)/g, `${v("\u03B3")}`],
    [/\btheta\b/g, `${v("\u03B8")}`],
    [/\bpi\b(?=\s+[A-Z])/g, "\u03C0"],
    [/\buK\b/g, "\u03BCK"]
  ];
  for (const [re, rep] of TOKEN_RULES) {
    out = applyOnTextNodes(
      out,
      (text) => typeof rep === "function" ? text.replace(re, rep) : text.replace(re, rep)
    );
  }
  return out;
}
function formatIonSpacing(raw) {
  const s = raw.trim();
  const ION_MAP = {
    HI: "H I",
    MgII: "Mg II",
    SiII: "Si II",
    CII: "C II",
    SiIII: "Si III",
    CIII: "C III",
    SiIV: "Si IV",
    CIV: "C IV",
    NV: "N V",
    OVI: "O VI",
    NeVIII: "Ne VIII",
    MgX: "Mg X",
    OVII: "O VII",
    OVIII: "O VIII",
    NeIX: "Ne IX",
    FeXVII: "Fe XVII",
    FeXXV: "Fe XXV"
  };
  return ION_MAP[s] ?? s;
}
function formatMathHtml(raw) {
  const escaped = escapeMathHtml(raw);
  const formatted = formatAstrophysicsEscaped(escaped);
  if (formatted.includes('<span class="cgs-math">') && formatted === `<span class="cgs-math">${formatted.slice(23, -7)}</span>`) {
    return formatted;
  }
  if (formatted !== escaped || /[α-ωΑ-Ω⊙★−×≈≤≥±Ṁ]/.test(formatted)) {
    return `<span class="cgs-math">${formatted}</span>`;
  }
  return formatted;
}
var CANVAS_MATH_PREPROCESS = [
  [/\b(?:chi\^2_nu|chi2_nu|chi\^2_ν)\b|χ²_ν|χ\^2_ν|χ\^2_nu/g, "\u03C7^{2}_{\u03BD}"],
  // Brace form first: the old `\}?…\b` pattern dropped `}` and left a literal one in `log_{10}(`.
  [/\blog(?:_\{10\}|_?10|₁₀)(?!\d)/g, "log_{10}"],
  [/\b(?:M_sun|Msun)\b|M[⊙☉]/g, `M_{${SUN}}`],
  [/\b(?:Z_sun|Zsun)\b|Z[⊙☉]/g, `Z_{${SUN}}`],
  [/\b(?:L_sun|Lsun)\b|L[⊙☉]/g, `L_{${SUN}}`],
  [/\bM_\{?halo\}?\b/g, "M_{halo}"],
  [/\bM_\{?vir\}?\b/g, "M_{vir}"],
  [/\bR_\{?vir\}?\b/g, "R_{vir}"],
  [/\bN_\{?HI\}?\b/g, "N_{HI}"],
  [/\bN_\{?H2\}?\b|N_H₂/g, "N_{H2}"],
  [/\bN_H\b/g, "N_{H}"],
  [/\bf_\{?esc\}?\b/g, "f_{esc}"],
  [/(?:τ_V|\btau_V)\b/g, "\u03C4_{V}"],
  [/(?:σ_8|\bsigma_8)\b/g, "\u03C3_{8}"],
  [/(?:Ω_m|\bOmega_m)\b/g, "\u03A9_{m}"],
  [/(?:Ω_b|\bOmega_b)\b/g, "\u03A9_{b}"],
  [/\bL_bol\b/g, "L_{bol}"],
  [/\bH_0\b/g, "H_{0}"],
  [/\bP_\{?CR\}?\b/g, "P_{CR}"],
  [/\bE_\{?AGN\}?\b/g, "E_{AGN}"],
  [/\bE_\{?bind\}?\b/g, "E_{bind}"],
  [/\bM200c\b|\bM_200c\b|M₂₀₀c/g, "M_{200c}"],
  [/\bM200\b|\bM_200\b|M₂₀₀/g, "M_{200}"],
  [/\bR200c\b|\bR_200c\b|R₂₀₀c/g, "R_{200c}"],
  [/\bR200\b|\bR_200\b|R₂₀₀/g, "R_{200}"],
  [/\bR_?500c\b|R₅₀₀c/g, "R_{500c}"],
  [/\bR_?500\b|R₅₀₀/g, "R_{500}"],
  [/\bM_?500c\b|M₅₀₀c/g, "M_{500c}"],
  [/\bM_?500\b|M₅₀₀/g, "M_{500}"],
  [/\bY_?500\b/g, "Y_{500}"],
  [/\bM_\*|\bM\*(?![A-Za-z0-9])|M★/g, `M_{${STAR}}`],
  [/\bj_\*|\bj\*(?![A-Za-z0-9])|j★/g, `j_{${STAR}}`],
  [/\bR_\{?1\/2,\*\}?\b/g, `R_{1/2,${STAR}}`],
  [/\bt_\{?cool,0\}?\b/g, "t_{cool,0}"],
  [/\bt_\{?cool\}?\b|\btcool\b/g, "t_{cool}"],
  [/\bt_\{?ff\}?\b|\btff\b/g, "t_{ff}"],
  [/\bt_c\b/g, "t_{c}"],
  [/\bt_\{?lb\}?\b/g, "t_{lb}"],
  [/\bn_H\b|\bnH\b/g, "n_{H}"],
  [/\bn_e\b|\bne\b(?=\s*[\[\(=&,\/]|$)/g, "n_{e}"],
  [/\bP_\{?th\}?\b|\bPth\b/g, "P_{th}"],
  [/\bP_B\b/g, "P_{B}"],
  [/\bP_\{?ram\}?\b/g, "P_{ram}"],
  [/\bP_\{?rest\}?\b/g, "P_{rest}"],
  [/\bP_\{?cav\}?\b/g, "P_{cav}"],
  [/\bE_\{?kin\}?\b/g, "E_{kin}"],
  [/\bE_\{?therm\}?\b|\bE_\{?th\}?\b/g, "E_{th}"],
  [/\bE_\{?cav\}?\b/g, "E_{cav}"],
  [/\bE_\{?diss\}?\b/g, "E_{diss}"],
  [/\bR_\{?strip\}?\b/g, "R_{strip}"],
  [/\bf_\{?strip\}?\b/g, "f_{strip}"],
  [/\bR_\{?mol\}?\b/g, "R_{mol}"],
  [/\bR_\{?ap\}?\b/g, "R_{ap}"],
  [/\bT_sl\b/g, "T_{sl}"],
  [/\bT_mw\b/g, "T_{mw}"],
  [/\bT_vir\b/g, "T_{vir}"],
  [/\bK_0\b|\bK0\b/g, "K_{0}"],
  [/\bL_X\b/g, "L_{X}"],
  [/\bb_\{?nt\}?\b/g, "b_{nt}"],
  [/\bb_\{?HSE\}?\b/g, "b_{HSE}"],
  [/\bv_\{?los\}?\b|\bvlos\b/g, "v_{los}"],
  [/\bv_\{?bulk\}?\b/g, "v_{bulk}"],
  [/\bv_\{?rot,\*\}?\b|v_rot,\*/g, `v_{rot,${STAR}}`],
  [/\bv_\{?rot,gas\}?\b/g, "v_{rot,gas}"],
  [/\bv_\{?rot\}?\b/g, "v_{rot}"],
  [/\bv_\{?circ\}?\b/g, "v_{circ}"],
  [/\bv_\{?max\}?\b/g, "v_{max}"],
  [/\bv_\{?rel\}?\b/g, "v_{rel}"],
  [/\bv_\{?phi\}?\b|\bvphi\b|v_φ/g, "v_{\u03C6}"],
  [/\bv_r\b/g, "v_{r}"],
  [/\bV_\{?flat\}?\b/g, "V_{flat}"],
  [/\bW_?50\b/g, "W_{50}"],
  [/\bW_?20\b/g, "W_{20}"],
  [/\bS_\{?nu\}?\b|S_ν/g, "S_{\u03BD}"],
  [/\bS_\{?int\}?\b/g, "S_{int}"],
  [/\bM_\{?bar\}?\b/g, "M_{bar}"],
  [/\bM_\{?gas\}?\b/g, "M_{gas}"],
  [/\bf_\{?pol\}?\b/g, "f_{pol}"],
  [/\bT_B\b/g, "T_{B}"],
  [/\bdE_\{?diss\}?\b/g, "dE_{diss}"],
  [/\bj_z\b/g, "j_{z}"],
  [/\bj_circ\b/g, "j_{circ}"],
  [/\bsigma_\{?turb\}?\b|σ_turb/g, "\u03C3_{turb}"],
  [/\bsigma_\{?los\}?\b|\bsigmalos\b|σ_los/g, "\u03C3_{los}"],
  [/\bsigma_v\b|σ_v/g, "\u03C3_{v}"],
  [/\bsigma_\*|σ_\*/g, `\u03C3_{${STAR}}`],
  [/\bSigma_\{?SFR\}?\b|Σ_SFR/g, "\u03A3_{SFR}"],
  [/\bSigma_\{?H2\}?\b|Σ_H2|Σ_H₂/g, "\u03A3_{H2}"],
  [/\bSigma_\{?HI\}?\b|Σ_HI/g, "\u03A3_{HI}"],
  [/\bSigma_\{?gas\}?\b|Σ_gas/g, "\u03A3_{gas}"],
  [/\bSigma_\*|Σ_\*/g, `\u03A3_{${STAR}}`],
  [/\bM_HI\b/g, "M_{HI}"],
  [/\bM_H2\b|M_H₂/g, "M_{H2}"],
  [/\bM_BH\b/g, "M_{BH}"],
  [/\bM_s\b/g, "M_{s}"],
  [/\bM_r\b/g, "M_{r}"],
  [/\bM_?20\b/g, "M_{20}"],
  [/\bf_H2\b|f_H₂/g, "f_{H2}"],
  [/\bf_disk\b/g, "f_{disk}"],
  [/\bf_bulge\b/g, "f_{bulge}"],
  [/\bf_gas\b/g, "f_{gas}"],
  [/\bf_ion\b/g, "f_{ion}"],
  [/\bf_c\b/g, "f_{c}"],
  [/\bkappa_rot\b|κ_rot/g, "\u03BA_{rot}"],
  [/\bc_SB\b/g, "c_{SB}"],
  [/\balpha_SB\b|α_SB/g, "\u03B1_{SB}"],
  [/\btau_dep\b|τ_dep/g, "\u03C4_{dep}"],
  [/\bDelta\s*T_\{?kSZ\}?\b|\bdT_\{?kSZ\}?\b|ΔT_kSZ/g, "\u0394T_{kSZ}"],
  [/\bmu_r\b|μ_r/g, "\u03BC_{r}"],
  [/\bW_r\b/g, "W_{r}"],
  [/\bN_th\b/g, "N_{th}"],
  [/\bu_tail\b/g, "u_{tail}"],
  [/\bR_e\b|\bRe\b(?=\s|$)/g, "R_{e}"],
  [/\bR_p\b|\bRp\b(?=\s|$)/g, "R_{P}"],
  [/\bMdot\b/g, "\u1E40"],
  [/\bH2\b|H₂/g, "H_{2}"],
  [/\bDelta\b/g, "\u0394"],
  [/\bsigma\b/g, "\u03C3"],
  [/\btheta\b/g, "\u03B8"],
  [/\bpi\b(?=\s+[A-Z])/g, "\u03C0"],
  [/\buK\b/g, "\u03BCK"],
  [/\bAv(?==)/g, "A_{V}"],
  [/\bkm\/s\b/g, "km s^{-1}"],
  [/\berg\/s\b/g, "erg s^{-1}"],
  [/\bdyn\/cm\^2\b|\bdyn\/cm²/g, "dyn cm^{-2}"],
  [/\brad\/m\^2\b|\brad\/m²/g, "rad m^{-2}"],
  [/\bMsun\/yr\b/g, `M_{${SUN}} yr^{-1}`],
  [new RegExp(`M_\\{${SUN}\\}/yr`, "g"), `M_{${SUN}} yr^{-1}`],
  // Standalone 1e38 -> 10^{38}
  [/(?<![A-Za-z0-9_.])1e([+-]?\d+)(?![A-Za-z0-9_.])/g, (_m, exp) => `10^{${normalizeMinus(exp.replace(/^\+/, ""))}}`],
  // Unicode superscripts & subscripts -> brace syntax for uniform crisp rendering
  [/([\u2070\u00b9\u00b2\u00b3\u2074-\u2079\u207a\u207b\u02d9]+)/g, (_m, s) => `^{${decodeUnicodeSup(s)}}`],
  [/([\u2080-\u2089]+)/g, (_m, s) => `_{${decodeUnicodeSub(s)}}`]
];

// src/lib/shortcutKeys.ts
function isMacPlatform(nav) {
  let targetNav = nav;
  if (targetNav === void 0) {
    try {
      targetNav = globalThis.navigator;
    } catch {
      return false;
    }
  }
  if (!targetNav || typeof targetNav !== "object") return false;
  let uadPlatform = "";
  let navPlatform = "";
  try {
    const uad = targetNav.userAgentData;
    if (uad && typeof uad === "object" && typeof uad.platform === "string") {
      uadPlatform = uad.platform;
    }
  } catch {
  }
  try {
    if (typeof targetNav.platform === "string") {
      navPlatform = targetNav.platform;
    }
  } catch {
  }
  const platform = uadPlatform.trim() !== "" ? uadPlatform : navPlatform;
  return /mac|iphone|ipad|ipod/i.test(platform);
}
var MOD_CHORD = /((?:Mod\+)(?:(?:Mod|Shift)\+)*)(?!Mod\+|Shift\+)(\S)|([⇧]*⌘[⇧⌘]*)(?![⇧⌘])(\S)/g;
function formatShortcutLabel(label, mac = isMacPlatform()) {
  if (typeof label !== "string") return "";
  const isMac = mac === true;
  return label.replace(
    MOD_CHORD,
    (_m, modPrefix, modKey, glyphs, glyphKey) => {
      const shift = Boolean(modPrefix?.includes("Shift+")) || Boolean(glyphs?.includes("\u21E7"));
      const key = modKey ?? glyphKey ?? "";
      return isMac ? `\u2318${shift ? "\u21E7" : ""}${key}` : `Ctrl+${shift ? "Shift+" : ""}${key}`;
    }
  );
}

// src/lib/unifiedTooltip.ts
var TOOLTIP_ANCHOR_SELECTOR = "[data-tooltip], [data-tip], [data-tip-title], [data-cgs-title], [data-native-title], [title]";
var SKIP_TITLE_TAGS = /* @__PURE__ */ new Set(["IFRAME", "SCRIPT", "STYLE", "LINK", "HTML", "HEAD", "BODY"]);
var VIEWPORT_MARGIN = 10;
var ANCHOR_GAP = 8;
var TOOLTIP_ELEMENT_ID = "cgs-unified-tooltip";
var AUTO_ARIA_LABEL_ATTR = "data-cgs-auto-aria-label";
var AUTO_TOOLTIP_ATTR = "data-cgs-auto-tooltip";
var CROSS_FRAME_HIDE_MSG_TYPE = "cgs-hide-tooltip";
var MAX_SHOW_DELAY_MS = 1e4;
function safeContains(container, node) {
  if (!container || !node || typeof node !== "object" || typeof container.contains !== "function") {
    return false;
  }
  try {
    return container.contains(node);
  } catch {
    return false;
  }
}
var TAURI_ORIGINS = /* @__PURE__ */ new Set([
  "tauri://localhost",
  "http://tauri.localhost",
  "https://tauri.localhost"
]);
function isLoopbackHost(hostname) {
  return hostname === "127.0.0.1" || hostname === "localhost" || hostname === "::1" || hostname === "[::1]";
}
function isAllowedTooltipOrigin(origin) {
  if (typeof origin !== "string" || origin.length === 0) return false;
  try {
    if (typeof window === "undefined" || !window.location) return false;
    const expected = window.location.origin;
    if (expected === "null") return origin === "null";
    if (origin === expected) return true;
    if (isLoopbackHost(window.location.hostname) && TAURI_ORIGINS.has(origin)) {
      return true;
    }
    if (TAURI_ORIGINS.has(expected)) {
      const parsed = new URL(origin);
      return (parsed.protocol === "http:" || parsed.protocol === "https:") && isLoopbackHost(parsed.hostname);
    }
  } catch {
    return false;
  }
  return false;
}
function isAllowedTooltipMessageOrigin(origin, ev) {
  if (typeof window === "undefined" || !window.location) {
    if (typeof origin === "string" && origin.length > 0) return false;
    return true;
  }
  if (typeof origin !== "string" || origin.length === 0) {
    if (typeof window.MessageEvent === "function" && ev instanceof window.MessageEvent) {
      return false;
    }
    return origin === void 0;
  }
  return isAllowedTooltipOrigin(origin);
}
function resolveSafePostTargetOrigin(targetUrl) {
  if (typeof window === "undefined" || !window.location) return "/";
  if (targetUrl) {
    try {
      const base = window.location.href && window.location.href !== "about:blank" ? window.location.href : void 0;
      const parsed = base ? new URL(targetUrl, base) : new URL(targetUrl);
      if (parsed.protocol === "tauri:" && parsed.host === "localhost") {
        return "tauri://localhost";
      }
      if (parsed.origin && parsed.origin !== "null") {
        return parsed.origin;
      }
    } catch {
    }
  }
  if (window.location.origin && window.location.origin !== "null") {
    return window.location.origin;
  }
  return "/";
}
var REGISTRY_KEY = /* @__PURE__ */ Symbol.for("cgs.unifiedTooltip.activeControllerByDoc");
var activeControllerByDoc = globalThis[REGISTRY_KEY] ??= /* @__PURE__ */ new WeakMap();
var WARNING_ANCHORS = "[data-spectra-anomaly-chip], .hdf5-load-warn";
function tooltipSlots(payload, settings) {
  const showTitle = payload.title.length > 0;
  return {
    showTitle,
    // Body text is opt-in, except for warnings and when there is no title to show instead.
    showBody: payload.body.length > 0 && (settings.tooltipShowDetails || !showTitle || Boolean(payload.warning)),
    showPhysics: settings.tooltipShowPhysics && payload.physics.length > 0,
    showShortcut: settings.tooltipShowShortcuts && payload.shortcut.length > 0
  };
}
function isElementLike(node) {
  if (!node || typeof node !== "object") return false;
  if (typeof Element !== "undefined" && node instanceof Element) return true;
  const candidate = node;
  return typeof candidate.tagName === "string" && typeof candidate.hasAttribute === "function" && typeof candidate.getAttribute === "function" && typeof candidate.setAttribute === "function" && typeof candidate.removeAttribute === "function";
}
function shouldPromoteTitle(el) {
  const tag = el.tagName.toUpperCase();
  if (SKIP_TITLE_TAGS.has(tag)) return false;
  return el.hasAttribute("title");
}
function promoteNativeTitle(el) {
  if (!isElementLike(el) || !shouldPromoteTitle(el)) return null;
  const raw = el.getAttribute("title");
  el.removeAttribute("title");
  if (raw === null) return null;
  const trimmed = raw.trim();
  const isAutoAria = el.getAttribute(AUTO_ARIA_LABEL_ATTR) === "1";
  const isAutoTooltip = el.getAttribute(AUTO_TOOLTIP_ATTR) === "1";
  const hasVisibleText = (el.textContent ?? "").trim().length > 0;
  if (trimmed.length > 0) {
    el.setAttribute("data-cgs-title", trimmed);
    if (isAutoTooltip || !el.hasAttribute("data-tooltip") && !el.hasAttribute("data-tip") && !el.hasAttribute("data-tip-title")) {
      el.setAttribute("data-tooltip", trimmed);
      el.setAttribute(AUTO_TOOLTIP_ATTR, "1");
    }
    if (hasVisibleText) {
      if (isAutoAria) {
        el.removeAttribute("aria-label");
        el.removeAttribute(AUTO_ARIA_LABEL_ATTR);
      }
    } else if (isAutoAria || !el.hasAttribute("aria-label") && !el.hasAttribute("aria-labelledby")) {
      el.setAttribute("aria-label", trimmed);
      el.setAttribute(AUTO_ARIA_LABEL_ATTR, "1");
    }
    return trimmed;
  }
  el.removeAttribute("data-cgs-title");
  el.removeAttribute("data-native-title");
  if (isAutoTooltip) {
    el.removeAttribute("data-tooltip");
    el.removeAttribute(AUTO_TOOLTIP_ATTR);
  }
  if (isAutoAria) {
    el.removeAttribute("aria-label");
    el.removeAttribute(AUTO_ARIA_LABEL_ATTR);
  }
  return null;
}
function syncTooltipAriaLabel(el) {
  if (!isElementLike(el)) return;
  if (el.hasAttribute("data-cgs-title")) return;
  const text = (el.getAttribute("data-tooltip") ?? "").trim();
  const isAutoAria = el.getAttribute(AUTO_ARIA_LABEL_ATTR) === "1";
  if (!text && !isAutoAria) return;
  if (!isAutoAria && (el.hasAttribute("aria-label") || el.hasAttribute("aria-labelledby"))) return;
  const labelled = (el.labels?.length ?? 0) > 0 || typeof el.closest === "function" && el.closest("label") !== null;
  if (!text || labelled || (el.textContent ?? "").trim().length > 0) {
    if (isAutoAria) {
      el.removeAttribute("aria-label");
      el.removeAttribute(AUTO_ARIA_LABEL_ATTR);
    }
    return;
  }
  el.setAttribute("aria-label", text);
  el.setAttribute(AUTO_ARIA_LABEL_ATTR, "1");
}
function promoteSubtreeTitles(root) {
  if (!root || typeof root !== "object") return;
  if (isElementLike(root)) {
    promoteNativeTitle(root);
    syncTooltipAriaLabel(root);
  }
  if (typeof root.querySelectorAll !== "function") return;
  const nodes = root.querySelectorAll("[title]");
  for (let i = 0; i < nodes.length; i++) {
    promoteNativeTitle(nodes[i]);
  }
  const tipped = root.querySelectorAll("[data-tooltip]");
  for (let i = 0; i < tipped.length; i++) {
    syncTooltipAriaLabel(tipped[i]);
  }
}
function promoteAncestorTitles(el) {
  let cur = el;
  while (cur) {
    promoteNativeTitle(cur);
    cur = cur.parentElement;
  }
}
var SINGLE_KEY_RE = /^[A-Za-z0-9?\\/\[\],.;'=`~+\-←→↑↓]$/;
var NAMED_KEY_RE = /^(?:Esc|Escape|Space|Enter|Return|Tab|Backspace|Delete|Del|Insert|Home|End|PageUp|PageDown|Up|Down|Left|Right|ArrowUp|ArrowDown|ArrowLeft|ArrowRight|F(?:[1-9]|1[0-2]))$/i;
var MODIFIER_PREFIX_RE = /^(?:(?:[⌘⌥⇧⌃]+|(?:Cmd|Ctrl|Control|Alt|Opt|Option|Shift|Meta|Mod|Super)\+)+)(.+)$/i;
function isShortcutToken(token) {
  const t = token.trim();
  if (!t || t.length > 16) return false;
  if (SINGLE_KEY_RE.test(t) || NAMED_KEY_RE.test(t)) return true;
  const modMatch = t.match(MODIFIER_PREFIX_RE);
  if (!modMatch) return false;
  const baseKey = modMatch[1].trim();
  return SINGLE_KEY_RE.test(baseKey) || NAMED_KEY_RE.test(baseKey);
}
function extractLegacyShortcut(raw) {
  const m = raw.match(/\s+\(([^()]{1,32})\)\s*$/);
  if (!m) return { text: raw, shortcut: "" };
  const candidate = m[1].trim();
  if (candidate.length > 16) return { text: raw, shortcut: "" };
  const parts = candidate.split(/\s+(?:or|\/)\s+/i);
  if (parts.length > 2 || !parts.every(isShortcutToken)) {
    return { text: raw, shortcut: "" };
  }
  const stripped = raw.slice(0, m.index).trim();
  if (!stripped) return { text: raw, shortcut: "" };
  return { text: stripped, shortcut: candidate };
}
function tipLinesHtml(text) {
  const raw = String(text ?? "");
  const open = (s) => (s.match(/[([{]/g) ?? []).length - (s.match(/[)\]}]/g) ?? []).length;
  const pieces = raw.split(/(\s+\|\s+)/);
  const lines = [pieces[0]];
  for (let i = 1; i < pieces.length; i += 2) {
    const last = lines.length - 1;
    if (open(lines[last]) > 0) lines[last] += pieces[i] + pieces[i + 1];
    else lines.push(pieces[i + 1]);
  }
  return lines.map((line) => formatMathHtml(line)).join("<br>");
}
function parseSingleLineOrMultiline(raw, explicitPhysics, explicitShortcut, placement) {
  const lines = raw.split(/\r?\n/).map((line) => line.trim()).filter((line) => line.length > 0);
  if (lines.length === 0) return null;
  if (lines.length === 1) {
    const first = lines[0];
    const parsed = explicitShortcut ? { text: first, shortcut: explicitShortcut } : extractLegacyShortcut(first);
    const shortcut = parsed.shortcut;
    if (parsed.text.length <= 54) {
      return {
        title: parsed.text,
        body: "",
        physics: explicitPhysics,
        shortcut,
        placement
      };
    }
    return {
      title: "",
      body: parsed.text,
      physics: explicitPhysics,
      shortcut,
      placement
    };
  }
  const headParsed = explicitShortcut ? { text: lines[0], shortcut: explicitShortcut } : extractLegacyShortcut(lines[0]);
  return {
    title: headParsed.text,
    body: lines.slice(1).join("\n"),
    physics: explicitPhysics,
    shortcut: headParsed.shortcut,
    placement
  };
}
var isWarningAnchor = (el) => typeof el.matches === "function" && el.matches(WARNING_ANCHORS);
function parseTooltipPayload(el) {
  if (!isElementLike(el)) return null;
  if (el.hasAttribute("data-tip-ignore")) return null;
  promoteNativeTitle(el);
  const explicitTitle = (el.getAttribute("data-tip-title") ?? "").trim();
  const explicitBody = (el.getAttribute("data-tip") ?? "").trim();
  const explicitDataTooltip = (el.getAttribute("data-tooltip") ?? "").trim();
  const explicitPhysics = (el.getAttribute("data-tip-physics") ?? "").trim();
  const shortcut = (el.getAttribute("data-tip-shortcut") ?? "").trim();
  const rawPlacement = (el.getAttribute("data-tip-placement") ?? "auto").toLowerCase();
  const placement = rawPlacement === "top" || rawPlacement === "bottom" || rawPlacement === "left" || rawPlacement === "right" ? rawPlacement : "auto";
  if (explicitTitle || explicitBody) {
    return {
      title: explicitTitle,
      body: explicitBody,
      physics: explicitPhysics,
      shortcut,
      placement,
      ...isWarningAnchor(el) ? { warning: true } : {}
    };
  }
  if (explicitDataTooltip) {
    return parseSingleLineOrMultiline(explicitDataTooltip, explicitPhysics, shortcut, placement);
  }
  const promotedRaw = (el.getAttribute("data-cgs-title") ?? el.getAttribute("data-native-title") ?? "").trim();
  if (!promotedRaw) return null;
  return parseSingleLineOrMultiline(promotedRaw, explicitPhysics, shortcut, placement);
}
var POPUP_ROLES = /* @__PURE__ */ new Set(["menu", "dialog", "listbox", "tree", "grid"]);
function hasRenderedOpenMenu(doc) {
  if (!doc || typeof doc.querySelectorAll !== "function") return false;
  const openers = doc.querySelectorAll("[aria-haspopup]");
  for (let i = 0; i < openers.length; i++) {
    const o = openers[i];
    let isRendered = true;
    if (typeof o.getClientRects === "function") {
      try {
        const rects = o.getClientRects();
        isRendered = rects ? rects.length > 0 : true;
      } catch {
        isRendered = true;
      }
    }
    if (o.getAttribute("aria-haspopup") === "menu" && o.getAttribute("aria-expanded") === "true" && isRendered) {
      return true;
    }
  }
  return false;
}
function anchorPopupOpen(anchor) {
  if (!isElementLike(anchor)) return false;
  if (anchor.getAttribute("aria-expanded") !== "true") return false;
  const ctrlId = anchor.getAttribute("aria-controls");
  const doc = anchor.ownerDocument ?? (typeof document !== "undefined" ? document : null);
  const target = ctrlId && doc && typeof doc.getElementById === "function" ? doc.getElementById(ctrlId) : null;
  if (!target) {
    const hp = anchor.getAttribute("aria-haspopup");
    return Boolean(hp && hp !== "false");
  }
  if (target.hidden) return false;
  const role = target.getAttribute("role") ?? "";
  return typeof target.classList?.contains === "function" && target.classList.contains("pop") || POPUP_ROLES.has(role);
}
function menuOpenElsewhere(anchor) {
  if (typeof document !== "undefined" && hasRenderedOpenMenu(document)) {
    let inMenu = false;
    for (let c = anchor; c; c = c.parentElement) {
      if (c.getAttribute("role") === "menu") {
        inMenu = true;
        break;
      }
    }
    if (!inMenu) return true;
  }
  if (typeof window !== "undefined" && window.parent && window.parent !== window) {
    try {
      if (hasRenderedOpenMenu(window.parent.document)) {
        return true;
      }
    } catch {
    }
  }
  return false;
}
function coversClearPopover(tip, anchor, doc) {
  if (!doc || typeof doc.querySelectorAll !== "function") return false;
  for (const pop of Array.from(doc.querySelectorAll("[data-tip-clear]"))) {
    if (pop.contains(anchor)) continue;
    const a = tip.getBoundingClientRect();
    const b = pop.getBoundingClientRect();
    if (a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top) return true;
  }
  return false;
}
function findTooltipAnchor(target) {
  if (!isElementLike(target)) return null;
  if (typeof target.closest !== "function") return null;
  const candidate = target.closest(TOOLTIP_ANCHOR_SELECTOR);
  if (candidate) {
    if (candidate.hasAttribute("data-tip-ignore")) return null;
    if (SKIP_TITLE_TAGS.has(candidate.tagName.toUpperCase())) return null;
    return candidate;
  }
  const label = target.closest("label");
  const control = label && "control" in label ? label.control : null;
  if (isElementLike(control) && typeof control.matches === "function" && control.matches(TOOLTIP_ANCHOR_SELECTOR)) {
    if (control.hasAttribute("data-tip-ignore")) return null;
    if (SKIP_TITLE_TAGS.has(control.tagName.toUpperCase())) return null;
    return control;
  }
  return null;
}
var ALLOWED_TIP_TAG_RE = /^<(?:br|span class="cgs-(?:math|supsub)"|\/span|var class="cgs-var"|\/var|sub|\/sub|sup|\/sup)>$/;
function sanitizeTooltipHtml(html) {
  return html.replace(
    /<[^>]*>|</g,
    (tok) => ALLOWED_TIP_TAG_RE.test(tok) ? tok : tok.replace(/</g, "&lt;").replace(/>/g, "&gt;")
  );
}
function setSafeTooltipSlot(slot, text) {
  const safeText = String(text ?? "");
  const rendered = tipLinesHtml(safeText);
  if (!rendered.includes("<")) {
    slot.textContent = safeText;
  } else {
    slot.innerHTML = sanitizeTooltipHtml(rendered);
  }
}
function readElementRect(el) {
  if (typeof el.getBoundingClientRect !== "function") return { kind: "invalid" };
  let r;
  try {
    r = el.getBoundingClientRect();
  } catch {
    return { kind: "invalid" };
  }
  if (!r || typeof r !== "object") return { kind: "invalid" };
  if (!Number.isFinite(r.left) || !Number.isFinite(r.top) || !Number.isFinite(r.width) || !Number.isFinite(r.height) || r.width < 0 || r.height < 0) {
    return { kind: "invalid" };
  }
  if (r.width === 0 && r.height === 0) return { kind: "zero" };
  if (r.width === 0 || r.height === 0) return { kind: "invalid" };
  const right = Number.isFinite(r.right) ? r.right : r.left + r.width;
  const bottom = Number.isFinite(r.bottom) ? r.bottom : r.top + r.height;
  if (!Number.isFinite(right) || !Number.isFinite(bottom)) {
    return { kind: "invalid" };
  }
  return {
    kind: "valid",
    rect: { left: r.left, top: r.top, right, bottom, width: r.width, height: r.height }
  };
}
function readComputedStyleSafe(win, el) {
  if (!win || typeof win.getComputedStyle !== "function") return null;
  try {
    return win.getComputedStyle(el);
  } catch {
    return null;
  }
}
function isClippingOverflow(value) {
  return value === "auto" || value === "scroll" || value === "hidden" || value === "clip";
}
var UnifiedTooltipController = class _UnifiedTooltipController {
  el = null;
  headEl = null;
  titleEl = null;
  shortcutEl = null;
  bodyEl = null;
  physicsEl = null;
  static HIDE_GRACE_MS = 150;
  activeAnchor = null;
  activePlacement = "auto";
  describedAnchor = null;
  prevDescribedBy = null;
  visible = false;
  showTimer = null;
  hideTimer = null;
  tooltipCssLoaded = false;
  tooltipCssPromise = null;
  ensureTooltipCss() {
    if (this.tooltipCssLoaded || this.tooltipCssPromise) return;
    const loadPromise = Promise.resolve().then(() => (init_unified_tooltip(), unified_tooltip_exports)).then(() => {
      this.tooltipCssLoaded = true;
      this.tooltipCssPromise = null;
      if (this.installed && this.visible && this.activeAnchor && this.activeAnchor.isConnected) {
        this.renderForAnchor(this.activeAnchor);
      }
    }).catch(() => {
      this.tooltipCssLoaded = false;
      this.tooltipCssPromise = null;
    });
    this.tooltipCssPromise = loadPromise;
  }
  installed = false;
  lastPointerDownAt = 0;
  observer = null;
  unsubSettings = null;
  onPointerEnterBound;
  onPointerOverBound;
  onPointerOutBound;
  onDocPointerLeaveBound;
  onPointerDownBound;
  onClickBound;
  onFocusInBound;
  onFocusOutBound;
  onKeyDownBound;
  onScrollBound;
  onResizeBound;
  onFullscreenChangeBound;
  onBlurBound;
  onMessageBound;
  installedDoc = null;
  installedDocEl = null;
  installedWin = null;
  verifiedParentOrigin = null;
  constructor() {
    this.onPointerEnterBound = (e) => {
      if (isElementLike(e.target)) {
        promoteAncestorTitles(e.target);
      }
    };
    this.onPointerOverBound = (e) => this.handlePointerOver(e);
    this.onPointerOutBound = (e) => this.handlePointerOut(e);
    this.onDocPointerLeaveBound = () => this.hide();
    this.onPointerDownBound = () => {
      this.lastPointerDownAt = Date.now();
      this.hide();
    };
    this.onClickBound = (e) => {
      const anchor = findTooltipAnchor(e.target);
      if (anchor && isWarningAnchor(anchor)) {
        this.activeAnchor = anchor;
        this.renderForAnchor(anchor);
      } else {
        this.hide();
      }
    };
    this.onFocusInBound = (e) => this.handleFocusIn(e);
    this.onFocusOutBound = (e) => this.handleFocusOut(e);
    this.onKeyDownBound = (e) => {
      if (e.key === "Escape") this.hide();
    };
    this.onScrollBound = (e) => this.handleScroll(e);
    this.onResizeBound = () => this.handleResize();
    this.onFullscreenChangeBound = () => this.hide();
    this.onBlurBound = () => this.hide();
    this.onMessageBound = (e) => {
      const msgEv = e;
      const data = msgEv?.data;
      if (!data || typeof data !== "object" || Array.isArray(data)) return;
      if (!Object.prototype.hasOwnProperty.call(data, "type")) return;
      const msgType = data.type;
      if (msgType !== CROSS_FRAME_HIDE_MSG_TYPE && msgType !== "cgs-settings-sync") {
        return;
      }
      if (typeof window !== "undefined") {
        const origin = typeof msgEv.origin === "string" ? msgEv.origin : void 0;
        if (!isAllowedTooltipMessageOrigin(origin, e)) {
          return;
        }
        const src = msgEv.source;
        if (src) {
          const isParentOrSelf = src === window.parent || src === window;
          let isChildFrame = false;
          if (!isParentOrSelf && msgType === CROSS_FRAME_HIDE_MSG_TYPE && typeof document !== "undefined" && typeof document.querySelectorAll === "function") {
            const frames = document.querySelectorAll("iframe");
            for (let i = 0; i < frames.length; i++) {
              if (frames[i].contentWindow === src) {
                isChildFrame = true;
                break;
              }
            }
          }
          if (!isParentOrSelf && !isChildFrame) {
            return;
          }
          if (src === window.parent && window.parent !== window && typeof origin === "string" && origin.length > 0) {
            this.verifiedParentOrigin = origin;
          }
        }
      }
      if (msgType !== CROSS_FRAME_HIDE_MSG_TYPE) return;
      this.hide();
    };
  }
  resolveParentPostTargetOrigin() {
    if (typeof window !== "undefined" && window.location) {
      try {
        const loc = window.location;
        const ancestorOrigin = loc.ancestorOrigins?.[0];
        if (ancestorOrigin) {
          const resolved = resolveSafePostTargetOrigin(ancestorOrigin);
          if (isAllowedTooltipOrigin(resolved)) {
            return resolved;
          }
        }
      } catch {
      }
    }
    const referrer = typeof document !== "undefined" ? document.referrer : "";
    if (referrer) {
      const resolved = resolveSafePostTargetOrigin(referrer);
      if (isAllowedTooltipOrigin(resolved)) {
        return resolved;
      }
    }
    if (this.verifiedParentOrigin && isAllowedTooltipOrigin(this.verifiedParentOrigin)) {
      return this.verifiedParentOrigin;
    }
    return resolveSafePostTargetOrigin(null);
  }
  broadcastHideToChildFrames() {
    if (typeof window !== "undefined" && window.parent && window.parent !== window) {
      try {
        const parentOrigin = this.resolveParentPostTargetOrigin();
        window.parent.postMessage({ type: CROSS_FRAME_HIDE_MSG_TYPE }, parentOrigin);
      } catch {
      }
    }
    if (typeof document === "undefined" || typeof document.querySelectorAll !== "function") return;
    const frames = document.querySelectorAll("iframe");
    for (let i = 0; i < frames.length; i++) {
      try {
        const frame = frames[i];
        const frameSrc = frame.getAttribute?.("src") ?? frame.src;
        const targetOrigin = resolveSafePostTargetOrigin(frameSrc);
        frame.contentWindow?.postMessage(
          { type: CROSS_FRAME_HIDE_MSG_TYPE },
          targetOrigin
        );
      } catch {
      }
    }
  }
  isVisible() {
    return this.visible;
  }
  getTooltipElement() {
    return this.el;
  }
  install() {
    if (this.installed || typeof document === "undefined" || !document.body) return;
    const existingController = activeControllerByDoc.get(document);
    if (existingController && existingController !== this) {
      existingController.dispose();
    }
    const doc = document;
    const docEl = doc.documentElement ?? null;
    const win = typeof window !== "undefined" ? window : null;
    this.installed = true;
    this.installedDoc = doc;
    this.installedDocEl = docEl;
    this.installedWin = win;
    activeControllerByDoc.set(doc, this);
    if (docEl && typeof docEl.setAttribute === "function") {
      docEl.setAttribute("data-cgs-unified-tooltip", "1");
    }
    if (typeof document.querySelectorAll === "function") {
      const existing = document.querySelectorAll(
        '[data-cgs-tooltip], #cgs-unified-tooltip, #cgs-tooltip, #tip.tip, .tip[role="tooltip"]'
      );
      for (let i = 0; i < existing.length; i++) {
        existing[i].remove();
      }
    }
    const card = document.createElement("div");
    card.id = TOOLTIP_ELEMENT_ID;
    card.className = "cgs-tooltip-card";
    card.setAttribute("data-cgs-tooltip", "");
    card.setAttribute("role", "tooltip");
    card.setAttribute("aria-hidden", "true");
    const head = document.createElement("div");
    head.className = "cgs-tip-head";
    head.setAttribute("data-tip-slot", "head");
    const title = document.createElement("span");
    title.className = "cgs-tip-title cgs-math";
    title.classList.add("cgs-tip-title", "cgs-math");
    title.setAttribute("data-tip-slot", "title");
    const shortcut = document.createElement("kbd");
    shortcut.className = "cgs-tip-kbd";
    shortcut.setAttribute("data-tip-slot", "shortcut");
    shortcut.hidden = true;
    head.appendChild(title);
    head.appendChild(shortcut);
    const body = document.createElement("div");
    body.className = "cgs-tip-body cgs-math";
    body.classList.add("cgs-tip-body", "cgs-math");
    body.setAttribute("data-tip-slot", "body");
    body.hidden = true;
    const physics = document.createElement("div");
    physics.className = "cgs-tip-physics cgs-math";
    physics.classList.add("cgs-tip-physics", "cgs-math");
    physics.setAttribute("data-tip-slot", "physics");
    physics.hidden = true;
    card.appendChild(head);
    card.appendChild(body);
    card.appendChild(physics);
    document.body.appendChild(card);
    this.el = card;
    this.headEl = head;
    this.titleEl = title;
    this.shortcutEl = shortcut;
    this.bodyEl = body;
    this.physicsEl = physics;
    const observeRoot = document.documentElement ?? document.body;
    promoteSubtreeTitles(observeRoot);
    if (typeof MutationObserver !== "undefined") {
      this.observer = new MutationObserver((records) => {
        for (let i = 0; i < records.length; i++) {
          const rec = records[i];
          if (rec.type === "attributes" && rec.attributeName === "title" && isElementLike(rec.target) && rec.target.hasAttribute("title")) {
            promoteNativeTitle(rec.target);
            if (this.visible && this.activeAnchor === rec.target) {
              this.renderForAnchor(this.activeAnchor);
            }
          } else if (rec.type === "attributes" && (rec.attributeName === "disabled" || rec.attributeName === "hidden" || rec.attributeName === "data-tip-ignore") && isElementLike(rec.target)) {
            const affectsActive = this.activeAnchor !== null && (this.activeAnchor === rec.target || safeContains(rec.target, this.activeAnchor));
            if (affectsActive && this.activeAnchor) {
              const target = rec.target;
              const anchor = this.activeAnchor;
              if (rec.attributeName === "data-tip-ignore" && (target.hasAttribute("data-tip-ignore") || anchor.hasAttribute("data-tip-ignore"))) {
                this.hide();
              } else if (rec.attributeName === "hidden" && (target.hasAttribute("hidden") || target.hidden === true || anchor.hasAttribute("hidden") || anchor.hidden === true)) {
                this.hide();
              } else if (rec.attributeName === "disabled" && (rec.target === this.activeAnchor || rec.target.tagName.toUpperCase() === "FIELDSET") && (target.hasAttribute("disabled") || target.disabled === true || anchor.hasAttribute("disabled") || anchor.disabled === true)) {
                this.hide();
              }
            }
          } else if (rec.type === "attributes" && rec.attributeName === "aria-expanded" && isElementLike(rec.target)) {
            if (this.visible && this.activeAnchor === rec.target && anchorPopupOpen(this.activeAnchor)) {
              this.hide();
            }
          } else if (rec.type === "attributes" && (rec.attributeName === "data-tooltip" || rec.attributeName === "data-tip" || rec.attributeName === "data-tip-title" || rec.attributeName === "data-tip-physics" || rec.attributeName === "data-tip-shortcut" || rec.attributeName === "data-tip-placement") && isElementLike(rec.target)) {
            if (rec.attributeName === "data-tooltip") {
              syncTooltipAriaLabel(rec.target);
            }
            if (this.visible && this.activeAnchor === rec.target) {
              this.renderForAnchor(this.activeAnchor);
            }
          } else if (rec.type === "childList" && rec.addedNodes.length > 0) {
            for (let j = 0; j < rec.addedNodes.length; j++) {
              const node = rec.addedNodes[j];
              if (isElementLike(node)) {
                promoteSubtreeTitles(node);
              }
            }
          }
        }
        if (this.activeAnchor && !this.activeAnchor.isConnected) {
          this.hide();
        }
      });
      try {
        this.observer.observe(observeRoot, {
          subtree: true,
          childList: true,
          attributes: true,
          attributeFilter: [
            "title",
            "data-tooltip",
            "data-tip",
            "data-tip-title",
            "data-tip-physics",
            "data-tip-shortcut",
            "data-tip-placement",
            "data-tip-ignore",
            "aria-expanded",
            "disabled",
            "hidden"
          ]
        });
      } catch {
        this.observer.disconnect();
        this.observer = null;
      }
    }
    doc.addEventListener("pointerenter", this.onPointerEnterBound, true);
    doc.addEventListener("pointerover", this.onPointerOverBound, true);
    doc.addEventListener("pointerout", this.onPointerOutBound, true);
    doc.addEventListener("pointerdown", this.onPointerDownBound, true);
    doc.addEventListener("click", this.onClickBound, true);
    doc.addEventListener("focusin", this.onFocusInBound, true);
    doc.addEventListener("focusout", this.onFocusOutBound, true);
    doc.addEventListener("keydown", this.onKeyDownBound, true);
    doc.addEventListener("fullscreenchange", this.onFullscreenChangeBound);
    if (docEl && typeof docEl.addEventListener === "function") {
      docEl.addEventListener("pointerleave", this.onDocPointerLeaveBound);
    }
    if (win) {
      win.addEventListener("scroll", this.onScrollBound, true);
      win.addEventListener("resize", this.onResizeBound);
      win.addEventListener("blur", this.onBlurBound);
      win.addEventListener("message", this.onMessageBound);
    }
    this.unsubSettings = settingsStore.subscribe((settings, changed) => {
      if (!settings.tooltipsEnabled) {
        this.hide();
        return;
      }
      if (this.visible && this.activeAnchor && (changed.has("tooltipShowShortcuts") || changed.has("tooltipShowPhysics") || changed.has("tooltipShowDetails"))) {
        this.renderForAnchor(this.activeAnchor);
      }
    });
  }
  clearHideTimer() {
    if (this.hideTimer !== null) {
      clearTimeout(this.hideTimer);
      this.hideTimer = null;
    }
  }
  clearTimer() {
    if (this.showTimer !== null) {
      clearTimeout(this.showTimer);
      this.showTimer = null;
    }
    this.clearHideTimer();
  }
  scheduleHide(delayMs = _UnifiedTooltipController.HIDE_GRACE_MS) {
    this.clearHideTimer();
    if (!this.visible) {
      this.hide();
      return;
    }
    this.hideTimer = setTimeout(() => {
      this.hideTimer = null;
      this.hide();
    }, delayMs);
  }
  linkDescribedBy(anchor) {
    this.unlinkDescribedBy();
    this.describedAnchor = anchor;
    this.prevDescribedBy = anchor.getAttribute("aria-describedby");
    const tokens = (this.prevDescribedBy ?? "").split(/\s+/).filter((t) => t.length > 0 && t !== TOOLTIP_ELEMENT_ID);
    tokens.push(TOOLTIP_ELEMENT_ID);
    anchor.setAttribute("aria-describedby", tokens.join(" "));
  }
  unlinkDescribedBy() {
    if (!this.describedAnchor) return;
    if (this.prevDescribedBy === null) {
      this.describedAnchor.removeAttribute("aria-describedby");
    } else {
      this.describedAnchor.setAttribute("aria-describedby", this.prevDescribedBy);
    }
    this.describedAnchor = null;
    this.prevDescribedBy = null;
  }
  handlePointerOver(e) {
    if (e.pointerType === "touch") return;
    if (safeContains(this.el, e.target)) {
      this.clearHideTimer();
      return;
    }
    if (isElementLike(e.target)) {
      if (e.target.tagName.toUpperCase() === "IFRAME") {
        this.hide();
        return;
      }
      promoteAncestorTitles(e.target);
    }
    const anchor = findTooltipAnchor(e.target);
    if (!anchor) return;
    promoteAncestorTitles(anchor);
    const settings = settingsStore.get();
    if (!settings.tooltipsEnabled) {
      this.hide();
      return;
    }
    if (anchor === this.activeAnchor && (this.visible || this.showTimer !== null)) {
      this.clearHideTimer();
      return;
    }
    this.scheduleShow(anchor, settings.tooltipDelayMs);
  }
  handlePointerOut(e) {
    if (!this.activeAnchor) return;
    const related = e.relatedTarget;
    if (related) {
      if (safeContains(this.activeAnchor, related) || findTooltipAnchor(related) === this.activeAnchor) {
        this.clearHideTimer();
        return;
      }
      if (safeContains(this.el, related)) {
        this.clearHideTimer();
        return;
      }
    }
    const target = e.target;
    const fromAnchor = !target || safeContains(this.activeAnchor, target) || findTooltipAnchor(target) === this.activeAnchor;
    const fromTooltip = safeContains(this.el, target);
    if (!fromAnchor && !fromTooltip) return;
    this.scheduleHide();
  }
  handleFocusIn(e) {
    if (isElementLike(e.target)) {
      if (e.target.tagName.toUpperCase() === "IFRAME") {
        this.hide();
        return;
      }
      promoteAncestorTitles(e.target);
    }
    const anchor = findTooltipAnchor(e.target);
    if (!anchor) return;
    promoteAncestorTitles(anchor);
    const settings = settingsStore.get();
    if (!settings.tooltipsEnabled) {
      this.hide();
      return;
    }
    if (Date.now() - this.lastPointerDownAt < 150) return;
    let isFocusVisible = true;
    if (typeof anchor.matches === "function") {
      try {
        isFocusVisible = anchor.matches(":focus-visible");
      } catch {
        isFocusVisible = true;
      }
    }
    if (!isFocusVisible) return;
    this.scheduleShow(anchor, Math.min(settings.tooltipDelayMs, 220));
  }
  handleFocusOut(e) {
    if (!this.activeAnchor) return;
    const target = e.target;
    const fromAnchor = !target || target === this.activeAnchor || safeContains(this.activeAnchor, target) || findTooltipAnchor(target) === this.activeAnchor;
    const fromTooltip = Boolean(
      this.el && target && (target === this.el || safeContains(this.el, target))
    );
    if (!fromAnchor && !fromTooltip) return;
    const related = e.relatedTarget;
    if (related && (safeContains(this.activeAnchor, related) || findTooltipAnchor(related) === this.activeAnchor || safeContains(this.el, related))) {
      return;
    }
    this.hide();
  }
  handleScroll(e) {
    if (!this.activeAnchor) return;
    if (!this.activeAnchor.isConnected) {
      this.hide();
      return;
    }
    const target = e?.target;
    const doc = this.installedDoc ?? (typeof document !== "undefined" ? document : null);
    const isScrollContainer = isElementLike(target) && target !== doc?.documentElement && target !== doc?.body;
    if (isScrollContainer) {
      if (typeof target.contains === "function" && !safeContains(target, this.activeAnchor)) {
        return;
      }
      if (!this.visible) {
        this.hide();
        return;
      }
      const cRes = readElementRect(target);
      if (cRes.kind === "valid") {
        const aRect = this.resolveAnchorRect(this.activeAnchor);
        if (!aRect) {
          this.hide();
          return;
        }
        const win = this.installedWin ?? (typeof window !== "undefined" ? window : null);
        const style = readComputedStyleSafe(win, target);
        const clipsX = isClippingOverflow(style?.overflowX);
        const clipsY = isClippingOverflow(style?.overflowY);
        if (clipsY && (aRect.bottom <= cRes.rect.top || aRect.top >= cRes.rect.bottom) || clipsX && (aRect.right <= cRes.rect.left || aRect.left >= cRes.rect.right)) {
          this.hide();
          return;
        }
      }
    } else if (!this.visible) {
      this.hide();
      return;
    }
    this.positionTooltip(this.activeAnchor, this.activePlacement, { hideIfOffscreen: true });
  }
  handleResize() {
    if (!this.visible || !this.activeAnchor) {
      if (this.activeAnchor && !this.activeAnchor.isConnected) {
        this.hide();
      }
      return;
    }
    if (!this.activeAnchor.isConnected) {
      this.hide();
      return;
    }
    this.positionTooltip(this.activeAnchor, this.activePlacement, { hideIfOffscreen: false });
  }
  resolveAnchorRect(anchor) {
    const primary = readElementRect(anchor);
    if (primary.kind === "valid") return primary.rect;
    if (primary.kind === "invalid") return null;
    const fallback = (typeof anchor.closest === "function" ? anchor.closest("label") : null) ?? anchor.parentElement;
    if (!fallback) return null;
    const fbRes = readElementRect(fallback);
    return fbRes.kind === "valid" ? fbRes.rect : null;
  }
  positionTooltip(anchor, placement, options) {
    if (!this.el || !anchor.isConnected) {
      this.hide();
      return false;
    }
    const rect = this.resolveAnchorRect(anchor);
    if (!rect) {
      this.hide();
      return false;
    }
    const win = this.installedWin ?? (typeof window !== "undefined" ? window : null);
    const doc = this.installedDoc ?? (typeof document !== "undefined" ? document : null);
    const docStyle = doc?.documentElement ? readComputedStyleSafe(win, doc.documentElement) : null;
    const rawZoom = docStyle ? parseFloat(docStyle.zoom || "1") : 1;
    const zoom = Number.isFinite(rawZoom) && rawZoom > 0 ? rawZoom : 1;
    const vw = win && Number.isFinite(win.innerWidth) && win.innerWidth > 0 ? win.innerWidth : 1280;
    const vh = win && Number.isFinite(win.innerHeight) && win.innerHeight > 0 ? win.innerHeight : 720;
    if (options?.hideIfOffscreen && (rect.bottom <= 0 || rect.top >= vh || rect.right <= 0 || rect.left >= vw)) {
      this.hide();
      return false;
    }
    this.el.style.left = "-9999px";
    this.el.style.top = "-9999px";
    this.el.classList.add("is-measuring");
    const rawW = Number(this.el.offsetWidth);
    const rawH = Number(this.el.offsetHeight);
    const tipW = (Number.isFinite(rawW) && rawW > 0 ? rawW : 220) * zoom;
    const tipH = (Number.isFinite(rawH) && rawH > 0 ? rawH : 48) * zoom;
    this.el.classList.remove("is-measuring");
    const marginX = vw > VIEWPORT_MARGIN * 2 ? VIEWPORT_MARGIN : 0;
    const marginY = vh > VIEWPORT_MARGIN * 2 ? VIEWPORT_MARGIN : 0;
    const place = (side) => {
      if (side === "bottom") {
        return {
          left: rect.left + rect.width / 2 - tipW / 2,
          top: rect.bottom + ANCHOR_GAP
        };
      }
      if (side === "top") {
        return {
          left: rect.left + rect.width / 2 - tipW / 2,
          top: rect.top - tipH - ANCHOR_GAP
        };
      }
      if (side === "right") {
        return {
          left: rect.right + ANCHOR_GAP,
          top: rect.top + rect.height / 2 - tipH / 2
        };
      }
      return {
        left: rect.left - tipW - ANCHOR_GAP,
        top: rect.top + rect.height / 2 - tipH / 2
      };
    };
    const fitsVert = (top) => top >= marginY && top + tipH <= vh - marginY;
    const fitsHoriz = (left) => left >= marginX && left + tipW <= vw - marginX;
    const order = placement === "top" ? ["top", "bottom", "right", "left"] : placement === "right" ? ["right", "bottom", "top", "left"] : placement === "left" ? ["left", "bottom", "top", "right"] : ["bottom", "top", "right", "left"];
    let chosenSide = order[0];
    let pos = place(chosenSide);
    for (const side of order) {
      const candidate = place(side);
      const ok = side === "top" || side === "bottom" ? fitsVert(candidate.top) : fitsHoriz(candidate.left) && fitsVert(candidate.top);
      if (ok) {
        chosenSide = side;
        pos = candidate;
        break;
      }
    }
    const maxLeft = Math.max(marginX, vw - tipW - marginX);
    const maxTop = Math.max(marginY, vh - tipH - marginY);
    let clampedLeft = Math.max(marginX, Math.min(maxLeft, Math.round(pos.left)));
    if (chosenSide === "right") {
      clampedLeft = Math.max(rect.right + 6, Math.min(maxLeft, Math.round(pos.left)));
      clampedLeft = Math.min(maxLeft, clampedLeft);
    }
    const clampedTop = Math.max(marginY, Math.min(maxTop, Math.round(pos.top)));
    const finalLeft = Math.round(clampedLeft / zoom);
    const finalTop = Math.round(clampedTop / zoom);
    if (!Number.isFinite(finalLeft) || !Number.isFinite(finalTop)) {
      this.hide();
      return false;
    }
    this.el.setAttribute("data-placement", chosenSide);
    this.el.style.left = `${finalLeft}px`;
    this.el.style.top = `${finalTop}px`;
    return true;
  }
  scheduleShow(anchor, delayMs) {
    if (!this.installed || !anchor.isConnected) {
      this.hide();
      return;
    }
    this.ensureTooltipCss();
    this.clearTimer();
    this.unlinkDescribedBy();
    this.activeAnchor = anchor;
    const safeDelay = Number.isFinite(delayMs) ? Math.min(MAX_SHOW_DELAY_MS, Math.max(0, delayMs)) : 0;
    if (this.visible || safeDelay <= 0) {
      this.renderForAnchor(anchor);
      return;
    }
    this.showTimer = setTimeout(() => {
      this.showTimer = null;
      if (!this.installed || this.activeAnchor !== anchor || !anchor.isConnected) {
        if (this.activeAnchor === anchor) this.hide();
        return;
      }
      if (!settingsStore.get().tooltipsEnabled) {
        this.hide();
        return;
      }
      this.renderForAnchor(anchor);
    }, safeDelay);
  }
  renderForAnchor(anchor) {
    if (!this.installed || !anchor.isConnected) {
      this.hide();
      return;
    }
    this.ensureTooltipCss();
    if (!this.el || !this.headEl || !this.titleEl || !this.shortcutEl || !this.bodyEl || !this.physicsEl) {
      return;
    }
    const settings = settingsStore.get();
    const payload = parseTooltipPayload(anchor);
    if (!settings.tooltipsEnabled && !payload?.warning) {
      this.hide();
      return;
    }
    if (!payload || menuOpenElsewhere(anchor) || anchorPopupOpen(anchor)) {
      this.hide();
      return;
    }
    const doc = this.installedDoc ?? (typeof document !== "undefined" ? document : null);
    const fsHost = doc ? doc.fullscreenElement ?? doc.body : null;
    if (fsHost && this.el.parentElement !== fsHost && typeof fsHost.appendChild === "function") {
      fsHost.appendChild(this.el);
    }
    const { showShortcut, showPhysics, showTitle, showBody } = tooltipSlots(payload, settings);
    if (!showTitle && !showBody && !showPhysics) {
      this.hide();
      return;
    }
    if (showTitle) {
      setSafeTooltipSlot(this.titleEl, payload.title);
    } else {
      this.titleEl.textContent = "";
    }
    this.titleEl.hidden = !showTitle;
    this.shortcutEl.textContent = formatShortcutLabel(payload.shortcut);
    this.shortcutEl.hidden = !showShortcut;
    this.headEl.hidden = !showTitle && !showShortcut;
    if (showBody) {
      setSafeTooltipSlot(this.bodyEl, payload.body);
    } else {
      this.bodyEl.textContent = "";
    }
    this.bodyEl.hidden = !showBody;
    if (showPhysics) {
      setSafeTooltipSlot(this.physicsEl, payload.physics);
    } else {
      this.physicsEl.textContent = "";
    }
    this.physicsEl.hidden = !showPhysics;
    this.el.classList[showBody || showPhysics ? "add" : "remove"]("has-text");
    this.activePlacement = payload.placement;
    if (!this.positionTooltip(anchor, payload.placement, { hideIfOffscreen: false })) {
      return;
    }
    this.el.setAttribute("aria-hidden", "false");
    this.el.classList.add("visible");
    this.visible = true;
    if (coversClearPopover(this.el, anchor, doc)) {
      this.hide();
      return;
    }
    this.linkDescribedBy(anchor);
    this.broadcastHideToChildFrames();
  }
  hide() {
    this.clearTimer();
    this.unlinkDescribedBy();
    this.activeAnchor = null;
    this.activePlacement = "auto";
    if (!this.el) {
      this.visible = false;
      return;
    }
    this.el.classList.remove("visible");
    this.el.setAttribute("aria-hidden", "true");
    this.visible = false;
  }
  dispose() {
    this.hide();
    this.observer?.disconnect();
    this.observer = null;
    this.unsubSettings?.();
    this.unsubSettings = null;
    const doc = this.installedDoc;
    const docEl = this.installedDocEl;
    const win = this.installedWin;
    if (doc) {
      doc.removeEventListener("pointerenter", this.onPointerEnterBound, true);
      doc.removeEventListener("pointerover", this.onPointerOverBound, true);
      doc.removeEventListener("pointerout", this.onPointerOutBound, true);
      doc.removeEventListener("pointerdown", this.onPointerDownBound, true);
      doc.removeEventListener("click", this.onClickBound, true);
      doc.removeEventListener("focusin", this.onFocusInBound, true);
      doc.removeEventListener("focusout", this.onFocusOutBound, true);
      doc.removeEventListener("keydown", this.onKeyDownBound, true);
      doc.removeEventListener("fullscreenchange", this.onFullscreenChangeBound);
    }
    if (docEl && typeof docEl.removeEventListener === "function") {
      docEl.removeEventListener("pointerleave", this.onDocPointerLeaveBound);
    }
    if (win) {
      win.removeEventListener("scroll", this.onScrollBound, true);
      win.removeEventListener("resize", this.onResizeBound);
      win.removeEventListener("blur", this.onBlurBound);
      win.removeEventListener("message", this.onMessageBound);
    }
    this.el?.remove();
    this.el = null;
    this.headEl = null;
    this.titleEl = null;
    this.shortcutEl = null;
    this.bodyEl = null;
    this.physicsEl = null;
    if (doc && activeControllerByDoc.get(doc) === this) {
      activeControllerByDoc.delete(doc);
      if (docEl && typeof docEl.removeAttribute === "function") {
        docEl.removeAttribute("data-cgs-unified-tooltip");
      }
    }
    this.installedDoc = null;
    this.installedDocEl = null;
    this.installedWin = null;
    this.verifiedParentOrigin = null;
    this.lastPointerDownAt = 0;
    this.installed = false;
  }
};
var unifiedTooltip = new UnifiedTooltipController();
function installUnifiedTooltip() {
  unifiedTooltip.install();
}
var TooltipManager = UnifiedTooltipController;
var tooltipManager = unifiedTooltip;
var installTooltipManager = installUnifiedTooltip;
export {
  TOOLTIP_ANCHOR_SELECTOR,
  TooltipManager,
  UnifiedTooltipController,
  anchorPopupOpen,
  applyStandaloneTooltipSettings,
  coversClearPopover,
  installTooltipManager,
  installUnifiedTooltip,
  menuOpenElsewhere,
  parseTooltipPayload,
  promoteAncestorTitles,
  promoteNativeTitle,
  promoteSubtreeTitles,
  standaloneTooltipSettings,
  syncTooltipAriaLabel,
  tipLinesHtml,
  tooltipManager,
  tooltipSlots,
  unifiedTooltip
};
