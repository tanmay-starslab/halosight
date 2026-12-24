/**
 * Universal Publication-Grade Mathematical & LaTeX-Style Typography Engine
 * Zero-dependency, 100% XSS-safe astrophysics typesetting for HTML DOM & Canvas 2D.
 *
 * Conventions:
 * - Physical variables (M, R, T, n, P, v, b, L, K, t, f, z, chi, sigma, kappa, ...) use
 *   publication serif italics (<var class="cgs-var">) paired with OS sans tabular digits & units.
 * - Subscripts & superscripts use line-height: 0 relative positioning so compact toolbars
 *   and pills never stretch vertically.
 * - Respects `body[data-math-mode="plain"]` for switching between Publication Math (LaTeX)
 *   and Plain Monospace modes.
 * - Never emits middot (U+00B7) or bullet (U+2022) characters.
 */

const MINUS = '\u2212'; // −
const TIMES = '\u00d7'; // ×
const STAR = '\u2605';  // ★
const SUN = '\u2299';   // ⊙
const THIN_SPACE = '\u2009';

export function escapeMathHtml(raw: string): string {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export const escapeHtml = escapeMathHtml;

const SUPERSCRIPT_MAP: Record<string, string> = {
  '\u2070': '0',
  '\u00b9': '1',
  '\u00b2': '2',
  '\u00b3': '3',
  '\u2074': '4',
  '\u2075': '5',
  '\u2076': '6',
  '\u2077': '7',
  '\u2078': '8',
  '\u2079': '9',
  '\u207a': '+',
  '\u207b': MINUS,
  '\u02d9': '.',
};

const SUBSCRIPT_MAP: Record<string, string> = {
  '\u2080': '0',
  '\u2081': '1',
  '\u2082': '2',
  '\u2083': '3',
  '\u2084': '4',
  '\u2085': '5',
  '\u2086': '6',
  '\u2087': '7',
  '\u2088': '8',
  '\u2089': '9',
};

function decodeUnicodeSup(s: string): string {
  let out = '';
  for (const ch of s) {
    out += SUPERSCRIPT_MAP[ch] ?? ch;
  }
  return out;
}

function decodeUnicodeSub(s: string): string {
  let out = '';
  for (const ch of s) {
    out += SUBSCRIPT_MAP[ch] ?? ch;
  }
  return out;
}

function v(sym: string): string {
  return `<var class="cgs-var">${sym}</var>`;
}

function normalizeMinus(s: string): string {
  return s.replace(/-/g, MINUS);
}

/**
 * Formats an ALREADY HTML-escaped LaTeX math expression (the inside of `$...$`).
 */
function formatEscapedLatexBody(rawEscaped: string): string {
  let s = rawEscaped.trim();
  if (!s) return '';

  // Remove \left and \right sizing directives
  s = s.replace(/\\(?:left|right)\b\s*/g, '');

  // Spacing commands
  s = s.replace(/\\,/g, THIN_SPACE);
  s = s.replace(/\\;/g, ' ');
  s = s.replace(/\\:/g, ' ');
  s = s.replace(/\\!/g, '');
  s = s.replace(/\\\s/g, ' ');
  s = s.replace(/\\quad\b/g, '  ');
  s = s.replace(/\\qquad\b/g, '   ');

  // Protect \mathrm{...}, \text{...}, \rm ... groups with placeholders so variables inside aren't italicized
  const romanTokens: string[] = [];
  const stashRoman = (inner: string): string => {
    const clean = inner
      .replace(/\\,/g, THIN_SPACE)
      .replace(/\\;/g, ' ')
      .replace(/\\ /g, ' ');
    const idx = romanTokens.length;
    romanTokens.push(clean);
    return `\uE000R${idx}\uE001`;
  };

  s = s.replace(/\\(?:mathrm|text|textrm|operatorname)\{([^{}]*)\}/g, (_, inner: string) => stashRoman(inner));
  // Subscript/superscript {\rm ...} -> keep outer braces for sub/sup matcher
  s = s.replace(/([_^])\{\\rm\s+([^{}]*)\}/g, (_, op: string, inner: string) => `${op}{${stashRoman(inner)}}`);
  // Legacy standalone {\rm ...}
  s = s.replace(/\{\\rm\s+([^{}]*)\}/g, (_, inner: string) => stashRoman(inner));
  // Bare \rm word inside subscript/superscript like t_{\rm cool}
  s = s.replace(/\\rm\s+([A-Za-z0-9,./+-]+)/g, (_, inner: string) => stashRoman(inner));

  // Common LaTeX macros & accented quantities
  s = s.replace(/\\dot\{M\}/g, 'Ṁ');
  s = s.replace(/\\dot\{([A-Za-z])\}/g, '$1\u0307');
  s = s.replace(/\\bar\{([A-Za-z])\}/g, '$1\u0304');
  s = s.replace(/\\hat\{([A-Za-z])\}/g, '$1\u0302');
  s = s.replace(/\\vec\{([A-Za-z])\}/g, '$1\u20D7');
  s = s.replace(/\\frac\{([^{}]+)\}\{([^{}]+)\}/g, '($1)/($2)');

  // Functions (upright)
  s = s.replace(/\\(log|ln|exp|sin|cos|tan|min|max|det|lim)(?![A-Za-z])/g, (_, fn: string) => stashRoman(fn));

  // Greek letters & math symbols (LaTeX control words terminate at any non-letter, including _ or ^)
  const LATEX_SYMBOLS: Array<[RegExp, string]> = [
    [/\\Delta(?![A-Za-z])/g, 'Δ'],
    [/\\Sigma(?![A-Za-z])/g, 'Σ'],
    [/\\Omega(?![A-Za-z])/g, 'Ω'],
    [/\\Lambda(?![A-Za-z])/g, 'Λ'],
    [/\\Gamma(?![A-Za-z])/g, 'Γ'],
    [/\\Theta(?![A-Za-z])/g, 'Θ'],
    [/\\Phi(?![A-Za-z])/g, 'Φ'],
    [/\\Psi(?![A-Za-z])/g, 'Ψ'],
    [/\\Pi(?![A-Za-z])/g, 'Π'],
    [/\\alpha(?![A-Za-z])/g, 'α'],
    [/\\beta(?![A-Za-z])/g, 'β'],
    [/\\gamma(?![A-Za-z])/g, 'γ'],
    [/\\delta(?![A-Za-z])/g, 'δ'],
    [/\\varepsilon(?![A-Za-z])/g, 'ε'],
    [/\\epsilon(?![A-Za-z])/g, 'ε'],
    [/\\zeta(?![A-Za-z])/g, 'ζ'],
    [/\\eta(?![A-Za-z])/g, 'η'],
    [/\\theta(?![A-Za-z])/g, 'θ'],
    [/\\iota(?![A-Za-z])/g, 'ι'],
    [/\\kappa(?![A-Za-z])/g, 'κ'],
    [/\\lambda(?![A-Za-z])/g, 'λ'],
    [/\\mu(?![A-Za-z])/g, 'μ'],
    [/\\nu(?![A-Za-z])/g, 'ν'],
    [/\\xi(?![A-Za-z])/g, 'ξ'],
    [/\\pi(?![A-Za-z])/g, 'π'],
    [/\\rho(?![A-Za-z])/g, 'ρ'],
    [/\\sigma(?![A-Za-z])/g, 'σ'],
    [/\\tau(?![A-Za-z])/g, 'τ'],
    [/\\varphi(?![A-Za-z])/g, 'φ'],
    [/\\phi(?![A-Za-z])/g, 'φ'],
    [/\\chi(?![A-Za-z])/g, 'χ'],
    [/\\psi(?![A-Za-z])/g, 'ψ'],
    [/\\omega(?![A-Za-z])/g, 'ω'],
    [/\\odot(?![A-Za-z])/g, SUN],
    [/\\star(?![A-Za-z])/g, STAR],
    [/\\ast(?![A-Za-z])/g, STAR],
    [/\\times(?![A-Za-z])/g, TIMES],
    [/\\cdot(?![A-Za-z])/g, THIN_SPACE],
    [/\\approx(?![A-Za-z])/g, '≈'],
    [/\\simeq(?![A-Za-z])/g, '≃'],
    [/\\sim(?![A-Za-z])/g, '∼'],
    [/\\pm(?![A-Za-z])/g, '±'],
    [/\\mp(?![A-Za-z])/g, '∓'],
    [/\\leq(?![A-Za-z])/g, '≤'],
    [/\\le(?![A-Za-z])/g, '≤'],
    [/\\geq(?![A-Za-z])/g, '≥'],
    [/\\ge(?![A-Za-z])/g, '≥'],
    [/\\neq(?![A-Za-z])/g, '≠'],
    [/\\ne(?![A-Za-z])/g, '≠'],
    [/\\ll(?![A-Za-z])/g, '≪'],
    [/\\gg(?![A-Za-z])/g, '≫'],
    [/\\propto(?![A-Za-z])/g, '∝'],
    [/\\infty(?![A-Za-z])/g, '∞'],
    [/\\to(?![A-Za-z])/g, '→'],
    [/\\rightarrow(?![A-Za-z])/g, '→'],
    [/\\leftarrow(?![A-Za-z])/g, '←'],
    [/\\leftrightarrow(?![A-Za-z])/g, '↔'],
    [/\\AA(?![A-Za-z])/g, 'Å'],
    [/\\angstrom(?![A-Za-z])/g, 'Å'],
    [/\\circ(?![A-Za-z])/g, '°'],
    [/\\degree(?![A-Za-z])/g, '°'],
    [/\\partial(?![A-Za-z])/g, '∂'],
    [/\\nabla(?![A-Za-z])/g, '∇'],
    [/\\%/g, '%'],
  ];
  for (const [re, rep] of LATEX_SYMBOLS) {
    s = s.replace(re, rep);
  }

  // Handle stacked ^{a}_{b} or _{b}^{a} first (e.g. \chi^2_\nu)
  s = s.replace(
    /\^(\{[^{}]+\}|[A-Za-z0-9α-ωΑ-Ω★⊙±−+-])_(\{[^{}]+\}|[A-Za-z0-9α-ωΑ-Ω★⊙±−+-])/g,
    (_, supRaw: string, subRaw: string) => {
      const sup = normalizeMinus(supRaw.startsWith('{') ? supRaw.slice(1, -1) : supRaw);
      const sub = normalizeMinus(subRaw.startsWith('{') ? subRaw.slice(1, -1) : subRaw);
      return `<span class="cgs-supsub"><sup>${sup}</sup><sub>${sub}</sub></span>`;
    },
  );
  s = s.replace(
    /_(\{[^{}]+\}|[A-Za-z0-9α-ωΑ-Ω★⊙±−+-])\^(\{[^{}]+\}|[A-Za-z0-9α-ωΑ-Ω★⊙±−+-])/g,
    (_, subRaw: string, supRaw: string) => {
      const sup = normalizeMinus(supRaw.startsWith('{') ? supRaw.slice(1, -1) : supRaw);
      const sub = normalizeMinus(subRaw.startsWith('{') ? subRaw.slice(1, -1) : subRaw);
      return `<span class="cgs-supsub"><sup>${sup}</sup><sub>${sub}</sub></span>`;
    },
  );

  // Superscripts: ^{...} or ^token
  s = s.replace(/\^\{([^{}]+)\}/g, (_, inner: string) => `<sup>${normalizeMinus(inner)}</sup>`);
  s = s.replace(/\^(\uE000R\d+\uE001|[+-]?\d+(?:\.\d+)?|[A-Za-z★⊙☉*])/g, (_, inner: string) => `<sup>${normalizeMinus(inner)}</sup>`);

  // Subscripts: _{...} or _token
  s = s.replace(/_\{([^{}]+)\}/g, (_, inner: string) => `<sub>${inner.replace(/\*/g, STAR)}</sub>`);
  s = s.replace(/_(\uE000R\d+\uE001|[A-Za-z0-9α-ωΑ-Ω★⊙☉*]+)/g, (_, inner: string) => `<sub>${inner.replace(/\*/g, STAR)}</sub>`);

  // Replace standalone ASCII minus with Unicode minus (avoiding HTML tags)
  const parts = s.split(/(<[^>]+>|\uE000R\d+\uE001)/g);
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (!p || p.startsWith('<') || p.startsWith('\uE000R')) continue;
    let t = p;
    // Strip remaining bare braces
    t = t.replace(/[{}]/g, '');
    // Replace minus sign
    t = t.replace(/-/g, MINUS);
    // Italicize single Latin physics variables and lowercase Greek symbols (not Roman numerals like VI/II)
    t = t.replace(/(?<![A-Za-z0-9])([A-Za-zαβγδεζηθικλμνξπρστυφχψω])(?![A-Za-z0-9])/g, (m, ch: string) => {
      // Keep common upright unit letters if immediately preceded by a number + space? Inside $...$ single letters are variables unless in \mathrm
      if (ch === 'K' && /\d\s*$/.test(t.slice(0, t.indexOf(m)))) return ch;
      return v(ch);
    });
    parts[i] = t;
  }
  s = parts.join('');

  // Restore roman tokens
  s = s.replace(/\uE000R(\d+)\uE001/g, (_, idxStr: string) => romanTokens[Number(idxStr)] ?? '');

  return `<span class="cgs-math">${s}</span>`;
}

/**
 * Stashes already-generated HTML tags during token passes so later regexes never touch tag attributes.
 */
function applyOnTextNodes(html: string, transform: (text: string) => string): string {
  const parts = html.split(/(<[^>]+>)/g);
  let insideSubOrSup = 0;
  for (let i = 0; i < parts.length; i++) {
    const seg = parts[i];
    if (!seg) continue;
    if (seg.startsWith('<')) {
      if (/^<(?:sub|sup|var|code)\b/i.test(seg)) insideSubOrSup++;
      else if (/^<\/(?:sub|sup|var|code)>/i.test(seg)) insideSubOrSup = Math.max(0, insideSubOrSup - 1);
      continue;
    }
    if (insideSubOrSup > 0) continue;
    parts[i] = transform(seg);
  }
  return parts.join('');
}

/**
 * Core astrophysics ASCII/Unicode -> publication HTML transformer on an ALREADY HTML-escaped string.
 */
function formatAstrophysicsEscaped(escaped: string): string {
  let out = escaped;

  // 1. Inline LaTeX $...$ (avoid matching currency like $50 alone: require non-space after opening $, non-space before closing $)
  out = out.replace(/\$\$([^$]+?)\$\$/g, (_, body: string) => formatEscapedLatexBody(body));
  out = out.replace(/(?<!\\)\$([^\s$](?:[^$]*?[^\s$])?)\$/g, (_, body: string) => {
    // Skip plain dollar currency like "$10" or "$5.00"
    if (/^\d+(?:[.,]\d+)?$/.test(body.trim())) return `$${body}$`;
    return formatEscapedLatexBody(body);
  });

  // 2. High-priority compound astrophysics tokens (order: most specific first)
  const TOKEN_RULES: Array<[RegExp, string | ((...args: string[]) => string)]> = [
    // Stacked chi^2_nu / chi2_nu / χ²_ν and bare chi^2
    [/\b(?:chi\^2_nu|chi2_nu|chi\^2_ν)\b|(?:χ²_ν|χ\^2_ν|χ\^2_nu)/g, `${v('χ')}<span class="cgs-supsub"><sup>2</sup><sub>ν</sub></span>`],
    [/\bchi\^2\b|χ\^2|χ²/g, `${v('χ')}<sup>2</sup>`],

    // Column density expressions: log10 N(OVI) / log_10 N(O VI) / log N(OVI) / logN
    [/\blog(?:_\{?10\}?|10|₁₀)\s*N\(([^)]+)\)/g, (_m, inner: string) => {
      const ion = formatIonSpacing(inner);
      return `log<sub>10</sub> ${v('N')}(${ion})`;
    }],
    [/\blog\s*N\(([^)]+)\)/g, (_m, inner: string) => {
      const ion = formatIonSpacing(inner);
      return `log ${v('N')}(${ion})`;
    }],
    [/\blog(?:_\{?10\}?|10|₁₀)\s+N\b/g, `log<sub>10</sub> ${v('N')}`],
    [/\blog(?:_\{?10\}?|10|₁₀)\s+T\b/g, `log<sub>10</sub> ${v('T')}`],
    [/\blog(?:_\{?10\}?|10|₁₀)\s+Z\b/g, `log<sub>10</sub> ${v('Z')}`],
    [/\blog(?:_\{?10\}?|10|₁₀)\b/g, 'log<sub>10</sub>'],
    [/\blogN\b/g, `log ${v('N')}`],
    [/\blog\s+N\b/g, `log ${v('N')}`],
    [/\blog\s+T\b/g, `log ${v('T')}`],
    [/\blog\s+Z\b/g, `log ${v('Z')}`],

    // Solar mass & metallicity units (handle both U+2299 ⊙ and U+2609 ☉)
    [/\b(?:M_sun|Msun|M_[⊙☉])\/(Gyr|Myr|yr)\b|M[⊙☉]\/(Gyr|Myr|yr)\b/g, (_m, u1: string, u2: string) => `M<sub>${SUN}</sub> ${u1 || u2}<sup>${MINUS}1</sup>`],
    [/\b(?:M_sun|Msun|M_[⊙☉])\b|M[⊙☉]/g, `M<sub>${SUN}</sub>`],
    [/\b(?:Z_sun|Zsun|Z_[⊙☉])\b|Z[⊙☉]/g, `Z<sub>${SUN}</sub>`],
    [/\b(?:L_sun|Lsun|L_[⊙☉])\b|L[⊙☉]/g, `L<sub>${SUN}</sub>`],

    // Stellar mass & halo mass / radii
    [/\bM_(?:1\/2,\*|half,\*)(?![A-Za-z0-9])/g, `${v('M')}<sub>1/2,${STAR}</sub>`],
    [/\bR_\{?1\/2,\*\}?(?![A-Za-z0-9])/g, `${v('R')}<sub>1/2,${STAR}</sub>`],
    [/\bM_\{?halo\}?\b/g, `${v('M')}<sub>halo</sub>`],
    [/\bM_\{?vir\}?\b/g, `${v('M')}<sub>vir</sub>`],
    [/\bR_\{?vir\}?\b/g, `${v('R')}<sub>vir</sub>`],
    [/\bM_(?:200c|200)\b|\bM200c\b|M₂₀₀c/g, `${v('M')}<sub>200c</sub>`],
    [/\bM200\b|M₂₀₀/g, `${v('M')}<sub>200</sub>`],
    [/\bR_(?:200c|200)\b|\bR200c\b|R₂₀₀c/g, `${v('R')}<sub>200c</sub>`],
    [/\bR200\b|R₂₀₀/g, `${v('R')}<sub>200</sub>`],
    [/\bR_?500c\b|R₅₀₀c/g, `${v('R')}<sub>500c</sub>`],
    [/\bR_?500\b|R₅₀₀/g, `${v('R')}<sub>500</sub>`],
    [/\bM_?500c\b|M₅₀₀c/g, `${v('M')}<sub>500c</sub>`],
    [/\bM_?500\b|M₅₀₀/g, `${v('M')}<sub>500</sub>`],
    [/\bY_?500\b/g, `${v('Y')}<sub>500</sub>`],
    [/\bM_\*|\bM\*(?![A-Za-z0-9])|M★/g, `${v('M')}<sub>${STAR}</sub>`],
    [/\bj_\*|\bj\*(?![A-Za-z0-9])|j★/g, `${v('j')}<sub>${STAR}</sub>`],
    [/\bj_z\b/g, `${v('j')}<sub>z</sub>`],
    [/\bj_circ\b/g, `${v('j')}<sub>circ</sub>`],

    // Cooling / free-fall / lookback timescales
    [/\bt_\{?cool,0\}?\b|\btcool,0\b/g, `${v('t')}<sub>cool,0</sub>`],
    [/\bt_\{?cool\}?\b|\btcool\b/g, `${v('t')}<sub>cool</sub>`],
    [/\bt_\{?ff\}?\b|\btff\b/g, `${v('t')}<sub>ff</sub>`],
    [/\bt_c\b|\btc(?=\/t_?ff)/g, `${v('t')}<sub>c</sub>`],
    [/\bt_\{?lb\}?\b/g, `${v('t')}<sub>lb</sub>`],
    [/\btau_\{?dep\}?\b|τ_dep/g, `${v('τ')}<sub>dep</sub>`],

    // Densities, temperatures, entropies, luminosities
    [/\bn_H\b|\bnH\b/g, `${v('n')}<sub>H</sub>`],
    [/\bN_\{?HI\}?\b/g, `${v('N')}<sub>HI</sub>`],
    [/\bN_\{?H2\}?\b|N_H₂/g, `${v('N')}<sub>H<sub>2</sub></sub>`],
    [/\bN_\{?AOD\}?\b/g, `${v('N')}<sub>AOD</sub>`],
    [/\bN_H\b/g, `${v('N')}<sub>H</sub>`],
    [/\bx_\{?HI\}?\b/g, `${v('x')}<sub>HI</sub>`],
    [/\bF_\{?CR\}?\b/g, `${v('F')}<sub>CR</sub>`],
    [/\bn_e,0\b/g, `${v('n')}<sub>e,0</sub>`],
    [/\bn_e\b|\bne\b(?=\s*[\[\(=&,\/]|$)/g, `${v('n')}<sub>e</sub>`],
    [/\bM_\{?Z,([A-Za-z]+)\}?\b/g, (_m, sub: string) => `${v('M')}<sub>Z,${sub}</sub>`],
    [/\bO_CC\b/g, 'O<sub>CC</sub>'],
    [/\bFe_Ia\b/g, 'Fe<sub>Ia</sub>'],
    [/\bN_AGB\b/g, 'N<sub>AGB</sub>'],
    [/\bL_X\b/g, `${v('L')}<sub>X</sub>`],
    [/\bL_bol\b/g, `${v('L')}<sub>bol</sub>`],
    [/\bT_sl\b/g, `${v('T')}<sub>sl</sub>`],
    [/\bT_mw\b/g, `${v('T')}<sub>mw</sub>`],
    [/\bT_vir\b/g, `${v('T')}<sub>vir</sub>`],
    [/\bT_B\b/g, `${v('T')}<sub>B</sub>`],
    [/\bK_0\b|\bK0\b/g, `${v('K')}<sub>0</sub>`],
    [/\bk_B\b|\bkB\b/g, `${v('k')}<sub>B</sub>`],
    [/\bH_0\b|H₀/g, `${v('H')}<sub>0</sub>`],
    [/(?:Ω_m|Ωm|\bOmega_m)\b/g, 'Ω<sub>m</sub>'],
    [/(?:Ω_b|Ωb|\bOmega_b)\b/g, 'Ω<sub>b</sub>'],
    [/(?:Ω_Λ|\bOmega_Lambda)\b/g, 'Ω<sub>Λ</sub>'],
    [/(?:σ_8|\bsigma_8)\b/g, `${v('σ')}<sub>8</sub>`],
    [/(?:τ_V|\btau_V)\b/g, `${v('τ')}<sub>V</sub>`],
    [/\bf_\{?esc\}?\b/g, `${v('f')}<sub>esc</sub>`],
    [/\bp_0\b|p₀/g, `${v('p')}<sub>0</sub>`],

    // Pressures, stripping, cavities, energies
    [/\bP_\{?th\}?\b|\bPth\b/g, `${v('P')}<sub>th</sub>`],
    [/\bP_B\b/g, `${v('P')}<sub>B</sub>`],
    [/\bP_\{?ram\}?\b/g, `${v('P')}<sub>ram</sub>`],
    [/\bP_\{?rest\}?\b/g, `${v('P')}<sub>rest</sub>`],
    [/\bP_\{?cav\}?\b/g, `${v('P')}<sub>cav</sub>`],
    [/\bE_\{?kin\}?\b/g, `${v('E')}<sub>kin</sub>`],
    [/\bE_\{?therm\}?\b|\bE_\{?th\}?\b/g, `${v('E')}<sub>th</sub>`],
    [/\bE_\{?cav\}?\b/g, `${v('E')}<sub>cav</sub>`],
    [/\bE_\{?diss\}?\b/g, `${v('E')}<sub>diss</sub>`],
    [/\bdE_\{?diss\}?\b/g, `d${v('E')}<sub>diss</sub>`],
    [/\bR_\{?strip\}?\b/g, `${v('R')}<sub>strip</sub>`],
    [/\bf_\{?strip\}?\b/g, `${v('f')}<sub>strip</sub>`],
    [/\bR_\{?mol\}?\b/g, `${v('R')}<sub>mol</sub>`],
    [/\bR_\{?ap\}?\b/g, `${v('R')}<sub>ap</sub>`],
    [/\bR_\{?HI\}?\b/g, `${v('R')}<sub>HI</sub>`],
    [/\bR_\{?H2\}?\b/g, `${v('R')}<sub>H<sub>2</sub></sub>`],
    [/\bR_90\b/g, `${v('R')}<sub>90</sub>`],
    [/\bR_\{?cav\}?\b/g, `${v('R')}<sub>cav</sub>`],
    [/\br_c\b/g, `${v('r')}<sub>c</sub>`],
    [/\bc_s\b/g, `${v('c')}<sub>s</sub>`],
    [/\bt_\{?cs\}?\b/g, `${v('t')}<sub>cs</sub>`],
    [/\bt_\{?age\}?\b/g, `${v('t')}<sub>age</sub>`],
    [/\bS_X\b/g, `${v('S')}<sub>X</sub>`],
    [/\bS_beta\b/g, `${v('S')}<sub>β</sub>`],
    [/\bS_\{?int\}?\b/g, `${v('S')}<sub>int</sub>`],
    [/\bS_\{?nu\}?\b|S_ν/g, `${v('S')}<sub>ν</sub>`],

    // Broadening & hydrostatic bias
    [/\bb_\{?nt\}?\b/g, `${v('b')}<sub>nt</sub>`],
    [/\bb_\{?HSE\}?\b/g, `${v('b')}<sub>HSE</sub>`],
    [/\bb_\{?th\}?\b/g, `${v('b')}<sub>th</sub>`],
    [/\bb_\{?eff\}?\b/g, `${v('b')}<sub>eff</sub>`],

    // Velocities & HI 21 cm kinematics
    [/\bv_\{?los\}?\b|\bvlos\b/g, `${v('v')}<sub>los</sub>`],
    [/\bv_\{?bulk\}?\b/g, `${v('v')}<sub>bulk</sub>`],
    [/\bv_\{?rot,\*\}?\b|v_rot,\*/g, `${v('v')}<sub>rot,${STAR}</sub>`],
    [/\bv_\{?rot,gas\}?\b/g, `${v('v')}<sub>rot,gas</sub>`],
    [/\bv_\{?rot\}?\b/g, `${v('v')}<sub>rot</sub>`],
    [/\bv_\{?circ\}?\b/g, `${v('v')}<sub>circ</sub>`],
    [/\bv_\{?max\}?\b/g, `${v('v')}<sub>max</sub>`],
    [/\bv_\{?rel\}?\b/g, `${v('v')}<sub>rel</sub>`],
    [/\bv_\{?esc\}?\b/g, `${v('v')}<sub>esc</sub>`],
    [/\bv_\{?vir\}?\b/g, `${v('v')}<sub>vir</sub>`],
    [/\bv_\{?cen\}?\b/g, `${v('v')}<sub>cen</sub>`],
    [/\bv_s\b/g, `${v('v')}<sub>s</sub>`],
    [/\bv_\{?phi\}?\b|\bvphi\b|v_φ/g, `${v('v')}<sub>φ</sub>`],
    [/\bv_r\b|\bvr\b(?=\s*[\[\(=,\/]|$)/g, `${v('v')}<sub>r</sub>`],
    [/\bV_\{?flat\}?\b/g, `${v('V')}<sub>flat</sub>`],
    [/\bW_?50\b/g, `${v('W')}<sub>50</sub>`],
    [/\bW_?20\b/g, `${v('W')}<sub>20</sub>`],

    // Dispersions & surface densities
    [/\bsigma_\{?turb\}?\b|σ_turb/g, `${v('σ')}<sub>turb</sub>`],
    [/\bsigma_\{?los\}?\b|\bsigmalos\b|σ_los/g, `${v('σ')}<sub>los</sub>`],
    [/\bsigma_v\b|σ_v/g, `${v('σ')}<sub>v</sub>`],
    [/\bsigma_\*|σ_\*/g, `${v('σ')}<sub>${STAR}</sub>`],
    [/\bSigma_\{?SFR\}?\b|Σ_SFR/g, 'Σ<sub>SFR</sub>'],
    [/\bSigma_\{?H2\}?\b|Σ_H2|Σ_H₂/g, 'Σ<sub>H<sub>2</sub></sub>'],
    [/\bSigma_\{?HI\}?\b|Σ_HI/g, 'Σ<sub>HI</sub>'],
    [/\bSigma_\{?gas\}?\b|Σ_gas/g, 'Σ<sub>gas</sub>'],
    [/\bSigma_\*|Σ_\*/g, `Σ<sub>${STAR}</sub>`],

    // Masses & fractions
    [/\bM_\{?disk,gas\}?\b/g, `${v('M')}<sub>disk,gas</sub>`],
    [/\bM_\{?gas\}?\b/g, `${v('M')}<sub>gas</sub>`],
    [/\bM_\{?bar\}?\b/g, `${v('M')}<sub>bar</sub>`],
    [/\bM_\{?HI\}?\b/g, `${v('M')}<sub>HI</sub>`],
    [/\bM_\{?H2\}?\b|M_H₂/g, `${v('M')}<sub>H<sub>2</sub></sub>`],
    [/\bM_\{?BH\}?\b/g, `${v('M')}<sub>BH</sub>`],
    [/\bM_\{?s\}?\b/g, `${v('M')}<sub>s</sub>`],
    [/\bM_r\b/g, `${v('M')}<sub>r</sub>`],
    [/\bM_1\b|M₁/g, `${v('M')}<sub>1</sub>`],
    [/\bM_2\b|M₂/g, `${v('M')}<sub>2</sub>`],
    [/\bf_\{?gas,2\}?\b/g, `${v('f')}<sub>gas,2</sub>`],
    [/\bf_\{?pol\}?\b/g, `${v('f')}<sub>pol</sub>`],
    [/\bf_\{?H2\}?\b|f_H₂/g, `${v('f')}<sub>H<sub>2</sub></sub>`],
    [/\bf_\{?disk\}?\b/g, `${v('f')}<sub>disk</sub>`],
    [/\bf_\{?bulge\}?\b/g, `${v('f')}<sub>bulge</sub>`],
    [/\bf_\{?gas\}?\b/g, `${v('f')}<sub>gas</sub>`],
    [/\bf_\{?ion\}?\b/g, `${v('f')}<sub>ion</sub>`],
    [/\bf_\{?ex-situ\}?\b|\bf_exsitu\b/g, `${v('f')}<sub>ex-situ</sub>`],
    [/\bf_c\b/g, `${v('f')}<sub>c</sub>`],
    [/\bf_b\b/g, `${v('f')}<sub>b</sub>`],

    // Cool-core, SZ, morphology, environment
    [/\bkappa_\{?rot\}?\b|κ_rot/g, `${v('κ')}<sub>rot</sub>`],
    [/\bc_\{?SB\}?\b/g, `${v('c')}<sub>SB</sub>`],
    [/\balpha_\{?SB\}?\b|α_SB/g, `${v('α')}<sub>SB</sub>`],
    [/\btau_\{?dep,H2\}?\b|τ_dep,H2/g, `${v('τ')}<sub>dep,H<sub>2</sub></sub>`],
    [/\bDelta_\{?BTFR\}?\b|Δ_BTFR/g, 'Δ<sub>BTFR</sub>'],
    [/\bDelta\s*T_\{?kSZ\}?\b|\bdT_\{?kSZ\}?\b|ΔT_kSZ/g, `Δ${v('T')}<sub>kSZ</sub>`],
    [/\bM_?20\b/g, `${v('M')}<sub>20</sub>`],
    [/\bR_e\b|\bR_E\b/g, `${v('R')}<sub>e</sub>`],
    [/\bR_p\b|\bR_P\b/g, `${v('R')}<sub>P</sub>`],
    [/\blambda_1\/2\/3\b|λ_1\/2\/3/g, `${v('λ')}<sub>1/2/3</sub>`],
    [/\blambda_([123])\b|λ_([123])/g, (_m, d1: string, d2: string) => `${v('λ')}<sub>${d1 || d2}</sub>`],
    [/\blambda_obs\b|λ_obs/g, `${v('λ')}<sub>obs</sub>`],
    [/\blambda_rest\b|λ_rest/g, `${v('λ')}<sub>rest</sub>`],
    [/\blambda_Edd\b|λ_Edd/g, `${v('λ')}<sub>Edd</sub>`],
    [/\bdelta_5\b|δ_5/g, `${v('δ')}<sub>5</sub>`],
    [/\bd_\{?skel\}?\b/g, `${v('d')}<sub>skel</sub>`],
    [/\bd_\{?node\}?\b/g, `${v('d')}<sub>node</sub>`],
    [/\bd_\{?minima\}?\b/g, `${v('d')}<sub>minima</sub>`],
    [/\bd_\{?saddle_1\}?\b/g, `${v('d')}<sub>saddle,1</sub>`],
    [/\bmu_r\b|μ_r/g, `${v('μ')}<sub>r</sub>`],
    [/\bW_r\b/g, `${v('W')}<sub>r</sub>`],
    [/\bN_th\b/g, `${v('N')}<sub>th</sub>`],
    [/\bu_tail\b/g, `${v('u')}<sub>tail</sub>`],
    [/\bL_hat\b/g, `${v('L')}\u0302`],
    [/\bMdot\b/g, 'Ṁ'],
    [/\bH2\b|H₂/g, 'H<sub>2</sub>'],
    [/\bDelta\s+r\b|Δr/g, `Δ${v('r')}`],
    [/\bDelta\s+v\b|Δv/g, `Δ${v('v')}`],
    [/\bDelta\s+EW\b|ΔEW/g, 'ΔEW'],
    [/\bA_V\b/g, `${v('A')}<sub>V</sub>`],
    [/\bq_R\b|\bqR(?==)/g, `${v('q')}<sub>R</sub>`],

    // Powers of 10: 10^{...}, 10^-4, 10^11.0, 10¹¹.⁰
    [/\b10\^\{([^}]+)\}/g, (_m, exp: string) => `10<sup>${normalizeMinus(exp)}</sup>`],
    [/\b10\^([+-]?\d+(?:\.\d+)?)/g, (_m, exp: string) => `10<sup>${normalizeMinus(exp)}</sup>`],
    [/\b10([\u2070\u00b9\u00b2\u00b3\u2074-\u2079\u207a\u207b\u02d9.]+)/g, (_m, sup: string) => `10<sup>${decodeUnicodeSup(sup)}</sup>`],

    // Scientific 1e38 / 1e-4 standalone powers of 10
    [/(?<![A-Za-z0-9_.])1e([+-]?\d+)(?![A-Za-z0-9_.])/g, (_m, exp: string) => `10<sup>${normalizeMinus(exp.replace(/^\+/, ''))}</sup>`],

    // Compound slash units -> publication negative-exponent form
    [/\bkm\/s\b/g, `km s<sup>${MINUS}1</sup>`],
    [/\berg\/s\b/g, `erg s<sup>${MINUS}1</sup>`],
    [/\bdyn\/cm\^2\b|\bdyn\/cm²/g, `dyn cm<sup>${MINUS}2</sup>`],
    [/\berg\/cm\^3\b|\berg\/cm³/g, `erg cm<sup>${MINUS}3</sup>`],
    [/\brad\/m\^2\b|\brad\/m²/g, `rad m<sup>${MINUS}2</sup>`],

    // Units & numeric exponents: cm^-2, cm^-3, yr^-1, s^-1, m^-2, kpc^-2, pc^-2, arcmin^-2, R^2, 256^3, 128^2, 1s^2
    [
      /\b(cm|yr|Gyr|Myr|s|m|kpc|pc|Mpc|arcmin|arcsec|keV|erg|Hz|sr|deg|beam)\^\{?([+-]?\d+)\}?/g,
      (_m, unit: string, exp: string) => `${unit}<sup>${normalizeMinus(exp)}</sup>`,
    ],
    [
      /\b(cm|yr|Gyr|Myr|s|m|kpc|pc|Mpc|arcmin|arcsec|keV|erg|Hz|sr|deg|beam)([\u2070\u00b9\u00b2\u00b3\u2074-\u2079\u207a\u207b]+)/g,
      (_m, unit: string, sup: string) => `${unit}<sup>${decodeUnicodeSup(sup)}</sup>`,
    ],
    [/\bR\^2\b|R²/g, `${v('R')}<sup>2</sup>`],
    [/\b(\d+)\^(\d+)\b/g, (_m, base: string, exp: string) => `${base}<sup>${exp}</sup>`],
    [/\b(\d+)([\u00b2\u00b3])/g, (_m, base: string, sup: string) => `${base}<sup>${decodeUnicodeSup(sup)}</sup>`],
    [/\b1s\^2\b/g, '1s<sup>2</sup>'],

    // Greek words when written as standalone math words
    [/\bsigma\b/g, 'σ'],
    [/\bbeta\b(?=\s*=)/g, `${v('β')}`],
    [/\bgamma\b(?=\s*=)/g, `${v('γ')}`],
    [/\btheta\b/g, `${v('θ')}`],
    [/\bpi\b(?=\s+[A-Z])/g, 'π'],
    [/\buK\b/g, 'μK'],
  ];

  for (const [re, rep] of TOKEN_RULES) {
    out = applyOnTextNodes(out, (text) =>
      typeof rep === 'function' ? text.replace(re, rep) : text.replace(re, rep),
    );
  }

  return out;
}

/**
 * Spectroscopic ion spelling for display: "HI 1216" -> "H I 1216", "MgII 2796" -> "Mg II 2796".
 * Idempotent; stored labels keep the compact form because other code parses them.
 */
export function spaceIonLabel(label: string): string {
  return label.replace(/^([A-Z][a-z]?)([IVX]+)(?=[\s_]|$)/, '$1 $2');
}

function formatIonSpacing(raw: string): string {
  const s = raw.trim();
  const ION_MAP: Record<string, string> = {
    HI: 'H I',
    MgII: 'Mg II',
    SiII: 'Si II',
    CII: 'C II',
    SiIII: 'Si III',
    CIII: 'C III',
    SiIV: 'Si IV',
    CIV: 'C IV',
    NV: 'N V',
    OVI: 'O VI',
    NeVIII: 'Ne VIII',
    MgX: 'Mg X',
    OVII: 'O VII',
    OVIII: 'O VIII',
    NeIX: 'Ne IX',
    FeXVII: 'Fe XVII',
    FeXXV: 'Fe XXV',
  };
  return ION_MAP[s] ?? s;
}

/**
 * Formats an astrophysics label, KPI value, header, or tooltip into XSS-safe publication HTML.
 * Wraps the result in `<span class="cgs-math">...</span>` whenever math markup is produced.
 */
export function formatMathHtml(raw: string): string {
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

/**
 * Formats rich inline Markdown + LaTeX `$...$` + astrophysics math (for Ask Chat replies & docs).
 * 100% XSS-safe: escapes HTML first, preserves inline `` `code` `` verbatim, renders `**bold**`,
 * `*italic*`, `$...$` inline math, and ASCII astrophysics tokens.
 */
export function formatInlineLatexHtml(text: string): string {
  const raw = String(text ?? '');
  if (!raw) return '';

  // Split by code spans first so code is never touched by math or markdown rules
  const codeRe = /(`[^`]+`)/g;
  const segments = raw.split(codeRe);
  const out: string[] = [];

  for (const seg of segments) {
    if (!seg) continue;
    if (seg.startsWith('`') && seg.endsWith('`') && seg.length >= 2) {
      out.push(`<code>${escapeMathHtml(seg.slice(1, -1))}</code>`);
      continue;
    }

    // \( x \) and \[ x \] (common in Claude replies) become $$x$$, which has no currency or spacing rules.
    const mathSeg = seg.replace(/\\\[\s*([\s\S]+?)\s*\\\]|\\\(\s*([\s\S]+?)\s*\\\)/g, (_m, d?: string, i?: string) => `$$${d ?? i}$$`);
    // Handle **bold** (a single * inside is allowed, e.g. M*) while formatting math inside and outside bold
    const boldRe = /(\*\*(?:[^*]|\*(?!\*))+?\*\*)/g;
    const bParts = mathSeg.split(boldRe);
    for (const bp of bParts) {
      if (!bp) continue;
      if (bp.startsWith('**') && bp.endsWith('**') && bp.length >= 4) {
        const inner = formatAstrophysicsEscaped(escapeMathHtml(bp.slice(2, -2)));
        out.push(`<strong>${inner}</strong>`);
      } else {
        out.push(formatAstrophysicsEscaped(escapeMathHtml(bp)));
      }
    }
  }

  return out.join('');
}

/**
 * Formats a catalog mass/length string (e.g. `M★ 10¹¹.⁰ M☉`, `M₂₀₀ 10¹⁴.⁸ M☉`, `L = 18.4 Mpc`)
 * into crisp publication HTML for ScaleRail and headers.
 */
export function formatCatalogMassHtml(massLabel: string): string {
  const normalized = String(massLabel ?? '')
    .replace(/M₂₀₀(?!c)/g, 'M200c')
    .replace(/\s*\u00b7\s*/g, '.');
  return formatMathHtml(normalized);
}

// ============================================================================
// HTML5 Canvas 2D Rich Math Renderer
// ============================================================================

export interface MathRun {
  text: string;
  kind: 'normal' | 'italic' | 'sub' | 'sup';
  /** Optional stacked pair: draw `sup` above and `sub` below at same X advance */
  stacked?: { sup: string; sub: string };
}

export interface DrawMathTextOptions {
  align?: CanvasTextAlign;
  baseline?: CanvasTextBaseline;
  color?: string;
  font?: string;
  size?: number;
  weight?: string | number;
  family?: string;
  maxWidth?: number;
  plain?: boolean;
}

type CanvasReplaceRule = [RegExp, string | ((...args: string[]) => string)];

const CANVAS_MATH_PREPROCESS: CanvasReplaceRule[] = [
  [/\b(?:chi\^2_nu|chi2_nu|chi\^2_ν)\b|χ²_ν|χ\^2_ν|χ\^2_nu/g, 'χ^{2}_{ν}'],
  // Brace form first: the old `\}?…\b` pattern dropped `}` and left a literal one in `log_{10}(`.
  [/\blog(?:_\{10\}|_?10|₁₀)(?!\d)/g, 'log_{10}'],
  [/\b(?:M_sun|Msun)\b|M[⊙☉]/g, `M_{${SUN}}`],
  [/\b(?:Z_sun|Zsun)\b|Z[⊙☉]/g, `Z_{${SUN}}`],
  [/\b(?:L_sun|Lsun)\b|L[⊙☉]/g, `L_{${SUN}}`],
  [/\bM_\{?halo\}?\b/g, 'M_{halo}'],
  [/\bM_\{?vir\}?\b/g, 'M_{vir}'],
  [/\bR_\{?vir\}?\b/g, 'R_{vir}'],
  [/\bN_\{?HI\}?\b/g, 'N_{HI}'],
  [/\bN_\{?H2\}?\b|N_H₂/g, 'N_{H2}'],
  [/\bN_H\b/g, 'N_{H}'],
  [/\bf_\{?esc\}?\b/g, 'f_{esc}'],
  [/(?:τ_V|\btau_V)\b/g, 'τ_{V}'],
  [/(?:σ_8|\bsigma_8)\b/g, 'σ_{8}'],
  [/(?:Ω_m|\bOmega_m)\b/g, 'Ω_{m}'],
  [/(?:Ω_b|\bOmega_b)\b/g, 'Ω_{b}'],
  [/\bL_bol\b/g, 'L_{bol}'],
  [/\bH_0\b/g, 'H_{0}'],
  [/\bP_\{?CR\}?\b/g, 'P_{CR}'],
  [/\bE_\{?AGN\}?\b/g, 'E_{AGN}'],
  [/\bE_\{?bind\}?\b/g, 'E_{bind}'],
  [/\bM200c\b|\bM_200c\b|M₂₀₀c/g, 'M_{200c}'],
  [/\bM200\b|\bM_200\b|M₂₀₀/g, 'M_{200}'],
  [/\bR200c\b|\bR_200c\b|R₂₀₀c/g, 'R_{200c}'],
  [/\bR200\b|\bR_200\b|R₂₀₀/g, 'R_{200}'],
  [/\bR_?500c\b|R₅₀₀c/g, 'R_{500c}'],
  [/\bR_?500\b|R₅₀₀/g, 'R_{500}'],
  [/\bM_?500c\b|M₅₀₀c/g, 'M_{500c}'],
  [/\bM_?500\b|M₅₀₀/g, 'M_{500}'],
  [/\bY_?500\b/g, 'Y_{500}'],
  [/\bM_\*|\bM\*(?![A-Za-z0-9])|M★/g, `M_{${STAR}}`],
  [/\bj_\*|\bj\*(?![A-Za-z0-9])|j★/g, `j_{${STAR}}`],
  [/\bR_\{?1\/2,\*\}?\b/g, `R_{1/2,${STAR}}`],
  [/\bt_\{?cool,0\}?\b/g, 't_{cool,0}'],
  [/\bt_\{?cool\}?\b|\btcool\b/g, 't_{cool}'],
  [/\bt_\{?ff\}?\b|\btff\b/g, 't_{ff}'],
  [/\bt_c\b/g, 't_{c}'],
  [/\bt_\{?lb\}?\b/g, 't_{lb}'],
  [/\bn_H\b|\bnH\b/g, 'n_{H}'],
  [/\bn_e\b|\bne\b(?=\s*[\[\(=&,\/]|$)/g, 'n_{e}'],
  [/\bP_\{?th\}?\b|\bPth\b/g, 'P_{th}'],
  [/\bP_B\b/g, 'P_{B}'],
  [/\bP_\{?ram\}?\b/g, 'P_{ram}'],
  [/\bP_\{?rest\}?\b/g, 'P_{rest}'],
  [/\bP_\{?cav\}?\b/g, 'P_{cav}'],
  [/\bE_\{?kin\}?\b/g, 'E_{kin}'],
  [/\bE_\{?therm\}?\b|\bE_\{?th\}?\b/g, 'E_{th}'],
  [/\bE_\{?cav\}?\b/g, 'E_{cav}'],
  [/\bE_\{?diss\}?\b/g, 'E_{diss}'],
  [/\bR_\{?strip\}?\b/g, 'R_{strip}'],
  [/\bf_\{?strip\}?\b/g, 'f_{strip}'],
  [/\bR_\{?mol\}?\b/g, 'R_{mol}'],
  [/\bR_\{?ap\}?\b/g, 'R_{ap}'],
  [/\bT_sl\b/g, 'T_{sl}'],
  [/\bT_mw\b/g, 'T_{mw}'],
  [/\bT_vir\b/g, 'T_{vir}'],
  [/\bK_0\b|\bK0\b/g, 'K_{0}'],
  [/\bL_X\b/g, 'L_{X}'],
  [/\bb_\{?nt\}?\b/g, 'b_{nt}'],
  [/\bb_\{?HSE\}?\b/g, 'b_{HSE}'],
  [/\bv_\{?los\}?\b|\bvlos\b/g, 'v_{los}'],
  [/\bv_\{?bulk\}?\b/g, 'v_{bulk}'],
  [/\bv_\{?rot,\*\}?\b|v_rot,\*/g, `v_{rot,${STAR}}`],
  [/\bv_\{?rot,gas\}?\b/g, 'v_{rot,gas}'],
  [/\bv_\{?rot\}?\b/g, 'v_{rot}'],
  [/\bv_\{?circ\}?\b/g, 'v_{circ}'],
  [/\bv_\{?max\}?\b/g, 'v_{max}'],
  [/\bv_\{?rel\}?\b/g, 'v_{rel}'],
  [/\bv_\{?phi\}?\b|\bvphi\b|v_φ/g, 'v_{φ}'],
  [/\bv_r\b/g, 'v_{r}'],
  [/\bV_\{?flat\}?\b/g, 'V_{flat}'],
  [/\bW_?50\b/g, 'W_{50}'],
  [/\bW_?20\b/g, 'W_{20}'],
  [/\bS_\{?nu\}?\b|S_ν/g, 'S_{ν}'],
  [/\bS_\{?int\}?\b/g, 'S_{int}'],
  [/\bM_\{?bar\}?\b/g, 'M_{bar}'],
  [/\bM_\{?gas\}?\b/g, 'M_{gas}'],
  [/\bf_\{?pol\}?\b/g, 'f_{pol}'],
  [/\bT_B\b/g, 'T_{B}'],
  [/\bdE_\{?diss\}?\b/g, 'dE_{diss}'],
  [/\bj_z\b/g, 'j_{z}'],
  [/\bj_circ\b/g, 'j_{circ}'],
  [/\bsigma_\{?turb\}?\b|σ_turb/g, 'σ_{turb}'],
  [/\bsigma_\{?los\}?\b|\bsigmalos\b|σ_los/g, 'σ_{los}'],
  [/\bsigma_v\b|σ_v/g, 'σ_{v}'],
  [/\bsigma_\*|σ_\*/g, `σ_{${STAR}}`],
  [/\bSigma_\{?SFR\}?\b|Σ_SFR/g, 'Σ_{SFR}'],
  [/\bSigma_\{?H2\}?\b|Σ_H2|Σ_H₂/g, 'Σ_{H2}'],
  [/\bSigma_\{?HI\}?\b|Σ_HI/g, 'Σ_{HI}'],
  [/\bSigma_\{?gas\}?\b|Σ_gas/g, 'Σ_{gas}'],
  [/\bSigma_\*|Σ_\*/g, `Σ_{${STAR}}`],
  [/\bM_HI\b/g, 'M_{HI}'],
  [/\bM_H2\b|M_H₂/g, 'M_{H2}'],
  [/\bM_BH\b/g, 'M_{BH}'],
  [/\bM_s\b/g, 'M_{s}'],
  [/\bM_r\b/g, 'M_{r}'],
  [/\bM_?20\b/g, 'M_{20}'],
  [/\bf_H2\b|f_H₂/g, 'f_{H2}'],
  [/\bf_disk\b/g, 'f_{disk}'],
  [/\bf_bulge\b/g, 'f_{bulge}'],
  [/\bf_gas\b/g, 'f_{gas}'],
  [/\bf_ion\b/g, 'f_{ion}'],
  [/\bf_c\b/g, 'f_{c}'],
  [/\bkappa_rot\b|κ_rot/g, 'κ_{rot}'],
  [/\bc_SB\b/g, 'c_{SB}'],
  [/\balpha_SB\b|α_SB/g, 'α_{SB}'],
  [/\btau_dep\b|τ_dep/g, 'τ_{dep}'],
  [/\bDelta\s*T_\{?kSZ\}?\b|\bdT_\{?kSZ\}?\b|ΔT_kSZ/g, 'ΔT_{kSZ}'],
  [/\bmu_r\b|μ_r/g, 'μ_{r}'],
  [/\bW_r\b/g, 'W_{r}'],
  [/\bN_th\b/g, 'N_{th}'],
  [/\bu_tail\b/g, 'u_{tail}'],
  [/\bR_e\b|\bRe\b(?=\s|$)/g, 'R_{e}'],
  [/\bR_p\b|\bRp\b(?=\s|$)/g, 'R_{P}'],
  [/\bMdot\b/g, 'Ṁ'],
  [/\bH2\b|H₂/g, 'H_{2}'],
  [/\bDelta\b/g, 'Δ'],
  [/\bsigma\b/g, 'σ'],
  [/\btheta\b/g, 'θ'],
  [/\bpi\b(?=\s+[A-Z])/g, 'π'],
  [/\buK\b/g, 'μK'],
  [/\bAv(?==)/g, 'A_{V}'],
  [/\bkm\/s\b/g, 'km s^{-1}'],
  [/\berg\/s\b/g, 'erg s^{-1}'],
  [/\bdyn\/cm\^2\b|\bdyn\/cm²/g, 'dyn cm^{-2}'],
  [/\brad\/m\^2\b|\brad\/m²/g, 'rad m^{-2}'],
  [/\bMsun\/yr\b/g, `M_{${SUN}} yr^{-1}`],
  [new RegExp(`M_\\{${SUN}\\}/yr`, 'g'), `M_{${SUN}} yr^{-1}`],
  // Standalone 1e38 -> 10^{38}
  [/(?<![A-Za-z0-9_.])1e([+-]?\d+)(?![A-Za-z0-9_.])/g, (_m: string, exp: string) => `10^{${normalizeMinus(exp.replace(/^\+/, ''))}}`],
  // Unicode superscripts & subscripts -> brace syntax for uniform crisp rendering
  [/([\u2070\u00b9\u00b2\u00b3\u2074-\u2079\u207a\u207b\u02d9]+)/g, (_m: string, s: string) => `^{${decodeUnicodeSup(s)}}`],
  [/([\u2080-\u2089]+)/g, (_m: string, s: string) => `_{${decodeUnicodeSub(s)}}`],
];

const ITALIC_VAR_CHARS = new Set([
  'b', 'c', 'd', 'f', 'g', 'j', 'k', 'n', 'p', 'q', 'r', 't', 'u', 'v', 'x', 'y', 'z',
  'A', 'E', 'G', 'K', 'L', 'M', 'N', 'P', 'R', 'T', 'U', 'V', 'W', 'Y', 'Z',
  'α', 'β', 'γ', 'δ', 'ε', 'θ', 'κ', 'λ', 'μ', 'ν', 'ξ', 'ρ', 'σ', 'τ', 'φ', 'χ',
]);

function isWordBoundaryChar(ch: string | undefined): boolean {
  if (!ch) return true;
  return !/[A-Za-z0-9]/.test(ch);
}

const UNICODE_SUP_MAP: Record<string, string> = {
  '0': '\u2070',
  '1': '\u00b9',
  '2': '\u00b2',
  '3': '\u00b3',
  '4': '\u2074',
  '5': '\u2075',
  '6': '\u2076',
  '7': '\u2077',
  '8': '\u2078',
  '9': '\u2079',
  '-': '\u207b',
  '\u2212': '\u207b',
  '+': '',
};

/**
 * Formats a numeric value in publication-quality Unicode scientific notation
 * (e.g., `1.5×10⁻¹⁴`, `−2.3×10⁻⁴`, `0`) for direct Canvas `fillText()` tick/colorbar labels
 * without raw JavaScript `e+`/`e-` notation.
 */
export function formatSciUnicode(val: number, digits = 1, zeroThreshold = 1e-30): string {
  if (typeof val !== 'number' || !Number.isFinite(val)) return '—';
  if (val === 0 || Math.abs(val) < zeroThreshold) return '0';
  const sign = val < 0 ? '\u2212' : '';
  const abs = Math.abs(val);
  const exp = Math.floor(Math.log10(abs));
  let mant = abs / Math.pow(10, exp);
  let adjExp = exp;
  const rounded = Number(mant.toFixed(Math.max(0, digits)));
  if (rounded >= 10) {
    mant = rounded / 10;
    adjExp += 1;
  } else {
    mant = rounded;
  }
  const expStr = String(adjExp)
    .split('')
    .map((ch) => UNICODE_SUP_MAP[ch] ?? ch)
    .join('');
  if (digits === 0 && Math.abs(mant - 1) < 1e-9) {
    return `${sign}10${expStr}`;
  }
  const mantStr = mant.toFixed(Math.max(0, digits));
  return `${sign}${mantStr}\u00d710${expStr}`;
}

/**
 * Normalizes any inline LaTeX `$...$` delimiters and common LaTeX math commands
 * into HaloSight's Unicode/brace canvas math syntax so `drawMathText()` never renders
 * literal `$` signs or backslash macros.
 */
function normalizeInlineLatexForCanvas(raw: string): string {
  if (!raw.includes('$') && !raw.includes('\\')) return raw;
  let s = raw.replace(/\$([^$\n]+)\$/g, '$1');
  s = s
    .replace(/\\(?:mathrm|text|textrm|mathbf|mathit)\{([^{}]*)\}/g, '$1')
    .replace(/\{\\rm\s+([^{}]*)\}/g, '{$1}')
    .replace(/\\rm\s+/g, '')
    .replace(/\\,|\\;|\\:|\\!/g, ' ')
    .replace(/\\lambda(?![A-Za-z])/g, 'λ')
    .replace(/\\delta(?![A-Za-z])/g, 'δ')
    .replace(/\\Delta(?![A-Za-z])/g, 'Δ')
    .replace(/\\beta(?![A-Za-z])/g, 'β')
    .replace(/\\alpha(?![A-Za-z])/g, 'α')
    .replace(/\\gamma(?![A-Za-z])/g, 'γ')
    .replace(/\\mu(?![A-Za-z])/g, 'μ')
    .replace(/\\nu(?![A-Za-z])/g, 'ν')
    .replace(/\\sigma(?![A-Za-z])/g, 'σ')
    .replace(/\\Sigma(?![A-Za-z])/g, 'Σ')
    .replace(/\\theta(?![A-Za-z])/g, 'θ')
    .replace(/\\phi(?![A-Za-z])/g, 'φ')
    .replace(/\\rho(?![A-Za-z])/g, 'ρ')
    .replace(/\\tau(?![A-Za-z])/g, 'τ')
    .replace(/\\kappa(?![A-Za-z])/g, 'κ')
    .replace(/\\omega(?![A-Za-z])/g, 'ω')
    .replace(/\\Omega(?![A-Za-z])/g, 'Ω')
    .replace(/\\odot(?![A-Za-z])/g, SUN)
    .replace(/\\star(?![A-Za-z])/g, STAR)
    .replace(/\\times(?![A-Za-z])/g, '×')
    .replace(/\\pm(?![A-Za-z])/g, '±')
    .replace(/\\to(?![A-Za-z])/g, '→')
    .replace(/\\nabla(?![A-Za-z])/g, '∇')
    .replace(/\\AA(?![A-Za-z])/g, 'Å')
    .replace(/\s{2,}/g, ' ');
  return s;
}

/**
 * Parses an astrophysics expression into structured Canvas 2D typography runs.
 */
export function parseMathRuns(expr: string): MathRun[] {
  let s = normalizeInlineLatexForCanvas(String(expr ?? ''));
  if (!s) return [];

  for (const [re, rep] of CANVAS_MATH_PREPROCESS) {
    s = typeof rep === 'function' ? s.replace(re, rep) : s.replace(re, rep);
  }

  const runs: MathRun[] = [];
  const push = (run: MathRun) => {
    if (!run.text && !run.stacked) return;
    const prev = runs[runs.length - 1];
    if (prev && !prev.stacked && !run.stacked && prev.kind === run.kind) {
      prev.text += run.text;
    } else {
      runs.push(run);
    }
  };

  let i = 0;
  const n = s.length;

  const readScriptArg = (pos: number): [string, number] => {
    if (pos >= n) return ['', pos];
    if (s[pos] === '{') {
      const close = s.indexOf('}', pos + 1);
      if (close !== -1) {
        return [s.slice(pos + 1, close), close + 1];
      }
    }
    // Read single token: optional +/- followed by digits/decimal or identifier word
    const m = s.slice(pos).match(/^([+-]?\d+(?:\.\d+)?|[A-Za-z0-9α-ωΑ-Ω★⊙*]+)/);
    if (m) {
      return [m[1], pos + m[0].length];
    }
    return [s[pos], pos + 1];
  };

  while (i < n) {
    const ch = s[i];

    // Superscript or subscript (including stacked ^a_b or _b^a)
    if (ch === '^' || ch === '_') {
      const isSup = ch === '^';
      const [firstRaw, nextPos] = readScriptArg(i + 1);
      const first = isSup ? normalizeMinus(firstRaw) : firstRaw.replace(/\*/g, STAR);

      if (nextPos < n && ((isSup && s[nextPos] === '_') || (!isSup && s[nextPos] === '^'))) {
        const [secondRaw, afterBoth] = readScriptArg(nextPos + 1);
        const sup = isSup ? first : normalizeMinus(secondRaw);
        const sub = isSup ? secondRaw.replace(/\*/g, STAR) : first;
        push({ text: '', kind: 'normal', stacked: { sup, sub } });
        i = afterBoth;
        continue;
      }

      push({ text: first, kind: isSup ? 'sup' : 'sub' });
      i = nextPos;
      continue;
    }

    // Check if single-char physics variable followed immediately by _ or ^ or standing alone as math var
    const prevCh = i > 0 ? s[i - 1] : undefined;
    const nextCh = i + 1 < n ? s[i + 1] : undefined;
    if (
      ITALIC_VAR_CHARS.has(ch) &&
      isWordBoundaryChar(prevCh) &&
      (nextCh === '_' ||
        nextCh === '^' ||
        (isWordBoundaryChar(nextCh) &&
          // Avoid italicizing standalone units like [K], [s], [m], [g], or element symbols in ions like "O VI", "C IV", "H I", "N V"
          !(ch === 'K' && prevCh === '[') &&
          !(ch === 's' && (prevCh === ' ' || prevCh === '[')) &&
          !(ch === 'm' && (prevCh === ' ' || prevCh === '[')) &&
          !(ch === 'H' || ch === 'C' || ch === 'N' || ch === 'O' || ch === 'S') &&
          !(ch === 'M' && nextCh === ' ') &&
          !(ch === 'R' && prevCh === '(' && nextCh === ')') &&
          // Single-letter physics variables in formulas/axes: b, v, r, T, N, K, G, p, z, ε, σ, ξ, etc.
          (ch === 'b' ||
            ch === 'v' ||
            ch === 'r' ||
            ch === 'T' ||
            ch === 'N' ||
            ch === 'K' ||
            ch === 'G' ||
            ch === 'p' ||
            ch === 'z' ||
            ch === 'R' ||
            ch === 'M' ||
            ch === 'P' ||
            ch === 'E' ||
            ch === 'L' ||
            ch === 't' ||
            ch === 'f' ||
            ch === 'n' ||
            /[α-ω]/.test(ch))))
    ) {
      // Don't italicize "N" in "S/N" or "M" in "M☉" (already M_{⊙} -> wait: units M_{⊙} should stay upright!)
      const isUnitSolar = (ch === 'M' || ch === 'Z' || ch === 'L') && s.slice(i + 1, i + 5) === `_{${SUN}}`;
      const isSN = ch === 'N' && prevCh === '/';
      const isElementIon =
        (ch === 'N' || ch === 'C' || ch === 'O' || ch === 'H') &&
        nextCh === ' ' &&
        /^(?:I|II|III|IV|V|VI|VII|VIII|IX|X)\b/.test(s.slice(i + 2));
      const isPlainLetterInEnglish =
        (ch === 'a' || ch === 'A') && prevCh === ' ' && nextCh === ' ';
      const isColorLetter =
        (ch === 'U' || ch === 'V' || ch === 'J' || ch === 'g' || ch === 'r') &&
        (prevCh === '(' || nextCh === ')' || nextCh === ' ');

      if (isUnitSolar || isSN || isElementIon || isPlainLetterInEnglish) {
        push({ text: ch, kind: 'normal' });
      } else if (isColorLetter && (ch === 'U' || ch === 'V' || ch === 'J')) {
        push({ text: ch, kind: 'italic' });
      } else {
        push({ text: ch, kind: 'italic' });
      }
      i++;
      continue;
    }

    // Replace minus sign inside math context like " - " or "(-" -> keep readable
    push({ text: ch, kind: 'normal' });
    i++;
  }

  return runs;
}

interface ParsedCanvasFont {
  style: string;
  weight: string;
  sizePx: number;
  family: string;
}

function parseCanvasFont(fontStr: string, opts?: DrawMathTextOptions): ParsedCanvasFont {
  const f = (opts?.font || fontStr || '500 11px sans-serif').trim();
  const sizeMatch = f.match(/(\d+(?:\.\d+)?)px/i);
  const sizePx = opts?.size ?? (sizeMatch ? Number(sizeMatch[1]) : 11);
  const weightMatch = f.match(/\b(bold|bolder|lighter|[1-9]00)\b/i);
  const weight = opts?.weight !== undefined ? String(opts.weight) : (weightMatch ? weightMatch[1] : '500');
  const styleMatch = f.match(/\b(italic|oblique)\b/i);
  const style = styleMatch ? styleMatch[1] : 'normal';
  const afterPx = sizeMatch ? f.slice((sizeMatch.index ?? 0) + sizeMatch[0].length).trim() : '';
  const family = opts?.family || afterPx || '-apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif';
  return { style, weight, sizePx, family };
}

const MATH_SERIF_FAMILY = '"STIX Two Math", "Cambria Math", "Times New Roman", Georgia, serif';

function isPlainMathMode(opts?: DrawMathTextOptions): boolean {
  if (opts?.plain !== undefined) return opts.plain;
  if (typeof document !== 'undefined' && document.body) {
    return document.body.getAttribute('data-math-mode') === 'plain';
  }
  return false;
}

function fontForRun(base: ParsedCanvasFont, kind: MathRun['kind'], plain: boolean): string {
  if (kind === 'sub' || kind === 'sup') {
    const subSize = Math.max(7, Number((base.sizePx * 0.72).toFixed(2)));
    const fam = plain ? 'ui-monospace, "SF Mono", Menlo, monospace' : base.family;
    return `${base.weight} ${subSize}px ${fam}`;
  }
  if (kind === 'italic' && !plain) {
    return `italic ${base.weight} ${base.sizePx}px ${MATH_SERIF_FAMILY}`;
  }
  const fam = plain ? 'ui-monospace, "SF Mono", Menlo, monospace' : base.family;
  return `${base.style === 'normal' ? '' : `${base.style} `}${base.weight} ${base.sizePx}px ${fam}`.trim();
}

/**
 * Measures the total advance width (and approximate ascent/descent) of a rich math string on Canvas 2D.
 */
export function measureMathText(
  ctx: CanvasRenderingContext2D,
  expr: string,
  opts?: DrawMathTextOptions,
): { width: number; ascent: number; descent: number } {
  const base = parseCanvasFont(ctx.font, opts);
  const plain = isPlainMathMode(opts);
  const runs = parseMathRuns(expr);

  const prevFont = ctx.font;
  let totalW = 0;

  for (const run of runs) {
    if (run.stacked) {
      ctx.font = fontForRun(base, 'sup', plain);
      const wSup = ctx.measureText(run.stacked.sup).width;
      ctx.font = fontForRun(base, 'sub', plain);
      const wSub = ctx.measureText(run.stacked.sub).width;
      totalW += Math.max(wSup, wSub) + 0.5;
    } else {
      ctx.font = fontForRun(base, run.kind, plain);
      totalW += ctx.measureText(run.text).width + (run.kind === 'italic' && !plain ? 0.6 : 0);
    }
  }

  ctx.font = prevFont;
  return {
    width: totalW,
    ascent: base.sizePx * 0.85,
    descent: base.sizePx * 0.3,
  };
}

/**
 * Draws a rich astrophysics math expression onto an HTML5 Canvas 2D context with crisp
 * baseline-aligned subscripts, superscripts, Greek glyphs, and italic serif variables.
 * Supports `align`, `baseline`, `maxWidth`, and works inside rotated `ctx.rotate(-Math.PI / 2)` blocks.
 */
export function drawMathText(
  ctx: CanvasRenderingContext2D,
  expr: string,
  x: number,
  y: number,
  opts?: DrawMathTextOptions,
): number {
  const base = parseCanvasFont(ctx.font, opts);
  const plain = isPlainMathMode(opts);
  const runs = parseMathRuns(expr);
  if (runs.length === 0) return 0;

  const align = opts?.align ?? ctx.textAlign ?? 'left';
  const baseline = opts?.baseline ?? ctx.textBaseline ?? 'alphabetic';
  const measured = measureMathText(ctx, expr, opts);
  const scaleX = opts?.maxWidth && measured.width > opts.maxWidth && measured.width > 0
    ? opts.maxWidth / measured.width
    : 1;

  // Convert baseline to alphabetic reference yBase so sub/sup offsets stay rock-solid
  let yBase = y;
  if (baseline === 'middle') {
    yBase = y + base.sizePx * 0.34;
  } else if (baseline === 'top' || baseline === 'hanging') {
    yBase = y + base.sizePx * 0.82;
  } else if (baseline === 'bottom' || baseline === 'ideographic') {
    yBase = y - base.sizePx * 0.18;
  }

  const drawnW = measured.width * scaleX;
  let startX = x;
  if (align === 'center') {
    startX = x - drawnW * 0.5;
  } else if (align === 'right' || align === 'end') {
    startX = x - drawnW;
  }

  ctx.save();
  if (opts?.color) ctx.fillStyle = opts.color;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';

  if (scaleX < 1) {
    ctx.translate(startX, 0);
    ctx.scale(scaleX, 1);
    startX = 0;
  }

  let curX = startX;
  const supOffset = -base.sizePx * 0.38;
  const subOffset = base.sizePx * 0.24;

  for (const run of runs) {
    if (run.stacked) {
      ctx.font = fontForRun(base, 'sup', plain);
      ctx.fillText(run.stacked.sup, curX, yBase + supOffset);
      const wSup = ctx.measureText(run.stacked.sup).width;

      ctx.font = fontForRun(base, 'sub', plain);
      ctx.fillText(run.stacked.sub, curX, yBase + subOffset);
      const wSub = ctx.measureText(run.stacked.sub).width;

      curX += Math.max(wSup, wSub) + 0.5;
      continue;
    }

    ctx.font = fontForRun(base, run.kind, plain);
    const dy = run.kind === 'sup' ? supOffset : run.kind === 'sub' ? subOffset : 0;
    ctx.fillText(run.text, curX, yBase + dy);
    curX += ctx.measureText(run.text).width + (run.kind === 'italic' && !plain ? 0.6 : 0);
  }

  ctx.restore();
  return drawnW;
}

const PRETTY_SUP: Record<string, string> = {
  '0': '\u2070',
  '1': '\u00b9',
  '2': '\u00b2',
  '3': '\u00b3',
  '4': '\u2074',
  '5': '\u2075',
  '6': '\u2076',
  '7': '\u2077',
  '8': '\u2078',
  '9': '\u2079',
  '-': '\u207b',
};

/** Formats raw manifest unit strings (e.g. `cm^-2`, `uG`, `Zsun`) into Unicode text for plain DOM labels. */
export function formatPrettyUnits(raw: string): string {
  const s = String(raw || '').trim();
  if (!s) return '';
  return s
    .replace(/uG\b/g, 'μG')
    .replace(/Zsun\b/g, `Z${SUN}`)
    .replace(/Msun\b/g, `M${SUN}`)
    .replace(/Lsun\b/g, `L${SUN}`)
    .replace(/K\^1\/2/g, 'K¹ᐟ²')
    .replace(/\^(-?\d+)/g, (_, exp: string) =>
      exp
        .split('')
        .map((ch) => PRETTY_SUP[ch] ?? ch)
        .join(''),
    );
}

/** `41718, 44230, 46424 kpc`, with decimals only in small boxes. */
export function formatCenterKpc(c: readonly number[]): string {
  return `${c.map((v) => (Math.abs(v) >= 100 ? v.toFixed(0) : String(Number(v.toPrecision(3))))).join(', ')} kpc`;
}
