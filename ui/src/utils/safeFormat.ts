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
