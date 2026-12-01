import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  safeExp,
  safeFixed,
  safeLog10Fixed,
  safePrecision,
  safeRoundLocale,
  safeScaledFixed,
  safeSciThreshold,
  safeSignedFixed,
} from '../safeFormat';

describe('safeFormat finite-safe KPI & axis helpers', () => {
  it('safeFixed formats finite values and guards NaN/Infinity/null/undefined', () => {
    assert.equal(safeFixed(3.14159, 2), '3.14');
    assert.equal(safeFixed(0, 1), '0.0');
    assert.equal(safeFixed(-12.345, 1), '-12.3');
    assert.equal(safeFixed(Number.NaN, 2), '\u2014');
    assert.equal(safeFixed(Number.POSITIVE_INFINITY, 2), '\u2014');
    assert.equal(safeFixed(Number.NEGATIVE_INFINITY, 2), '\u2014');
    assert.equal(safeFixed(undefined, 2), '\u2014');
    assert.equal(safeFixed(null, 2, '--'), '--');
  });

  it('safeExp formats finite numbers in exponential notation and guards non-finite inputs', () => {
    assert.equal(safeExp(0.015, 1), '1.5e-2');
    assert.equal(safeExp(Number.NaN, 1), '\u2014');
    assert.equal(safeExp(Number.POSITIVE_INFINITY, 1), '\u2014');
    assert.equal(safeExp(undefined, 1, 'N/A'), 'N/A');
  });

  it('safeLog10Fixed guards zero, negative, NaN, and Infinity before Math.log10', () => {
    assert.equal(safeLog10Fixed(1e12, 2), '12.00');
    assert.equal(safeLog10Fixed(1e9, 1), '9.0');
    assert.equal(safeLog10Fixed(0, 2), '\u2014');
    assert.equal(safeLog10Fixed(-100, 2), '\u2014');
    assert.equal(safeLog10Fixed(Number.NaN, 2), '\u2014');
    assert.equal(safeLog10Fixed(Number.POSITIVE_INFINITY, 2), '\u2014');
    assert.equal(safeLog10Fixed(undefined, 2), '\u2014');
  });

  it('safeSignedFixed uses Unicode minus U+2212 and guards non-finite values', () => {
    assert.equal(safeSignedFixed(1.256, 2), '+1.26');
    assert.equal(safeSignedFixed(-0.84, 2), '\u22120.84');
    assert.equal(safeSignedFixed(0, 1), '+0.0');
    assert.equal(safeSignedFixed(Number.NaN, 2), '\u2014');
    assert.equal(safeSignedFixed(Number.NEGATIVE_INFINITY, 2), '\u2014');
  });

  it('safeScaledFixed guards non-finite values, zero scale, and overflow', () => {
    assert.equal(safeScaledFixed(0.254, 100, 1), '25.4');
    assert.equal(safeScaledFixed(Number.NaN, 100, 1), '\u2014');
    assert.equal(safeScaledFixed(0.5, 0, 1), '\u2014');
    assert.equal(safeScaledFixed(1e308, 100, 1), '\u2014');
  });

  it('safePrecision formats finite numbers and guards non-finite/nullish inputs', () => {
    assert.equal(safePrecision(12.3456, 4), '12.35');
    assert.equal(safePrecision(0, 3), '0.00');
    assert.equal(safePrecision(Number.NaN, 4), '\u2014');
    assert.equal(safePrecision(Number.POSITIVE_INFINITY, 4), '\u2014');
    assert.equal(safePrecision(null, 4, ''), '');
    assert.equal(safePrecision(undefined, 3, ''), '');
  });

  it('safeRoundLocale rounds finite values and guards non-finite/nullish inputs', () => {
    assert.equal(safeRoundLocale(0), '0');
    assert.equal(safeRoundLocale(42.6), (43).toLocaleString());
    assert.equal(safeRoundLocale(Number.NaN), '\u2014');
    assert.equal(safeRoundLocale(Number.POSITIVE_INFINITY), '\u2014');
    assert.equal(safeRoundLocale(null), '\u2014');
    assert.equal(safeRoundLocale(undefined, '--'), '--');
  });

  it('safeSciThreshold formats exact zero as fixed instead of 0.0e+0 and uses scientific below threshold', () => {
    assert.equal(safeSciThreshold(0, 0.01, 1, 2), '0.00');
    assert.equal(safeSciThreshold(0, 0.1, 2, 2), '0.00');
    assert.equal(safeSciThreshold(0.0045, 0.01, 1, 2), '4.5e-3');
    assert.equal(safeSciThreshold(-0.0045, 0.01, 1, 2), '-4.5e-3');
    assert.equal(safeSciThreshold(0.05, 0.1, 2, 2), '5.00e-2');
    assert.equal(safeSciThreshold(1.234, 0.01, 1, 2), '1.23');
    assert.equal(safeSciThreshold(Number.NaN, 0.01, 1, 2), '\u2014');
    assert.equal(safeSciThreshold(Number.POSITIVE_INFINITY, 0.01, 1, 2), '\u2014');
    assert.equal(safeSciThreshold(null, 0.01, 1, 2), '\u2014');
    assert.equal(safeSciThreshold(undefined, 0.01, 1, 2), '\u2014');
  });
});
