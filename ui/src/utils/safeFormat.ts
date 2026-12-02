/**
 * Finite-safe number formatting helpers for KPI cards, tables, and canvas axis
 * labels. Prevents `NaN`, `Infinity`, `null`, or `undefined` values from
 * throwing `TypeError` or leaking raw `NaN`/`Infinity` strings into the UI.
 */

export function safeFixed(value: unknown, digits = 2, fallback = '\u2014'): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return value.toFixed(digits);
}

export function safeExp(value: unknown, digits = 1, fallback = '\u2014'): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return value.toExponential(digits);
}

export function safePrecision(value: unknown, precision = 4, fallback = '\u2014'): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return value.toPrecision(precision);
}

export function safeRoundLocale(value: unknown, fallback = '\u2014'): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.round(value).toLocaleString();
}

export function safeSciThreshold(
  value: unknown,
  threshold: number,
  expDigits = 1,
  fixedDigits = 2,
  fallback = '\u2014',
): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  const abs = Math.abs(value);
  if (abs > 0 && abs < threshold) return value.toExponential(expDigits);
  return value.toFixed(fixedDigits);
}

export function safeLog10Fixed(value: unknown, digits = 2, fallback = '\u2014'): string {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return fallback;
  const lg = Math.log10(value);
  return Number.isFinite(lg) ? lg.toFixed(digits) : fallback;
}

export function safeSignedFixed(value: unknown, digits = 2, fallback = '\u2014'): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  const sign = value >= 0 ? '+' : '\u2212';
  return `${sign}${Math.abs(value).toFixed(digits)}`;
}

export function safeScaledFixed(
  value: unknown,
  scale: number,
  digits = 2,
  fallback = '\u2014',
): string {
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    !Number.isFinite(scale) ||
    scale === 0
  ) {
    return fallback;
  }
  const scaled = value * scale;
  return Number.isFinite(scaled) ? scaled.toFixed(digits) : fallback;
}

/**
 * Compact scientific formatter: fixed notation in [0.01, 1e4), otherwise `${mant}e${exp}`.
 * Returns `'0'` for zero or non-finite inputs.
 */
export function fmtSci(v: number, digits = 2): string {
  if (!Number.isFinite(v) || v === 0) return '0';
  const av = Math.abs(v);
  if (av >= 0.01 && av < 1e4) return v.toFixed(digits);
  const exp = Math.floor(Math.log10(av));
  const mant = v / Math.pow(10, exp);
  return `${mant.toFixed(digits)}e${exp}`;
}

/**
 * Exponential scientific formatter for nullable/optional numeric KPIs.
 * Returns `'0'` for zero and `fallback` for null/undefined/non-finite inputs.
 */
export function fmtSciExp(n: number | null | undefined, digits = 2, fallback = '--'): string {
  if (typeof n !== 'number' || !Number.isFinite(n)) return fallback;
  if (n === 0) return '0';
  return n.toExponential(digits);
}

/**
 * HTML scientific notation (`1.23 × 10<sup>4</sup>`) for positive finite values;
 * returns `'0'` for zero, negative, or non-finite values.
 */
export function fmtSciHtml(val: number, digits = 2): string {
  if (!Number.isFinite(val) || val <= 0) return '0';
  const exp = Math.floor(Math.log10(val));
  const mant = val / 10 ** exp;
  return `${mant.toFixed(digits)} \u00d7 10<sup>${exp}</sup>`;
}

/**
 * Finite-safe fixed formatter using Unicode minus (`−`, U+2212) for negative numbers.
 */
export function formatFinite(
  n: number | null | undefined,
  digits = 2,
  fallback = 'N/A',
): string {
  if (typeof n !== 'number' || !Number.isFinite(n)) return fallback;
  return n < 0 ? `\u2212${Math.abs(n).toFixed(digits)}` : n.toFixed(digits);
}
