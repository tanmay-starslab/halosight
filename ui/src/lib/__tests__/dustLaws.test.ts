import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DUST_LAWS, DUST_LAW_MAP } from '../../data/catalog';

// SDSS i, r, g effective wavelengths [um] (Fukugita et al. 1996 / Doi et al. 2010).
const SDSS_IRG_UM: readonly [number, number, number] = [0.748, 0.617, 0.469];

/** Calzetti et al. (2000), ApJ 533, 682, Eq. (4) with R_V = 4.05: A(lambda) / A_V = k(lambda) / R_V. */
function calzetti2000AOverAv(lambdaUm: number, rv = 4.05): number {
  const k =
    lambdaUm < 0.63
      ? 2.659 * (-2.156 + 1.509 / lambdaUm - 0.198 / lambdaUm ** 2 + 0.011 / lambdaUm ** 3) + rv
      : 2.659 * (-1.857 + 1.040 / lambdaUm) + rv;
  return k / rv;
}

/** Cardelli, Clayton & Mathis (1989), ApJ 345, 245, Eqs. (1)-(3) optical/NIR (1.1 <= x <= 3.3 um^-1). */
function ccm89AOverAv(lambdaUm: number, rv = 3.1): number {
  const y = 1 / lambdaUm - 1.82;
  const a =
    1 +
    0.17699 * y -
    0.50447 * y ** 2 -
    0.02427 * y ** 3 +
    0.72085 * y ** 4 +
    0.01979 * y ** 5 -
    0.7753 * y ** 6 +
    0.32999 * y ** 7;
  const b =
    1.41338 * y +
    2.28305 * y ** 2 +
    1.07233 * y ** 3 -
    5.38434 * y ** 4 -
    0.62251 * y ** 5 +
    5.3026 * y ** 6 -
    2.09002 * y ** 7;
  return a + b / rv;
}

/** Pei (1992), ApJ 395, 130, Eq. (20) & Table 4 Milky Way (R_V = 3.08): xi(lambda) / xi(0.55 um). */
function pei1992MwAOverAv(lambdaUm: number): number {
  const terms: ReadonlyArray<[number, number, number, number]> = [
    [165.0, 0.047, 90.0, 2.0],
    [14.0, 0.08, 4.0, 6.5],
    [0.045, 0.22, -1.95, 2.0],
    [0.002, 9.7, -1.95, 2.0],
    [0.002, 18.0, -1.8, 2.0],
    [0.012, 25.0, 0.0, 2.0],
  ];
  const xi = (lam: number) =>
    terms.reduce((acc, [a, l0, b, n]) => acc + a / ((lam / l0) ** n + (l0 / lam) ** n + b), 0);
  return xi(lambdaUm) / xi(0.55);
}

test('calzetti matches Calzetti et al. (2000) Eq. 4 (R_V = 4.05) at SDSS i,r,g and does not double-count scattering', () => {
  const law = DUST_LAW_MAP.calzetti;
  const expected = SDSS_IRG_UM.map((lam) => calzetti2000AOverAv(lam, 4.05));
  for (let idx = 0; idx < 3; idx++) {
    assert.ok(
      Math.abs(law.vec[idx] - expected[idx]) <= 0.001,
      `calzetti band ${idx}: got ${law.vec[idx]}, expected ${expected[idx].toFixed(4)}`,
    );
  }
  const slope = law.vec[2] / law.vec[0];
  const expectedSlope = expected[2] / expected[0];
  assert.ok(
    Math.abs(slope - expectedSlope) <= 0.002,
    `calzetti reddening slope A_g/A_i: got ${slope.toFixed(4)}, expected ${expectedSlope.toFixed(4)}`,
  );
  // Calzetti+00 is already an effective attenuation curve (scattering + geometry baked in).
  assert.equal(law.scat, 0);
});

test('temet and cardelli match CCM89 / Schlegel et al. (1998) Table 6 (R_V = 3.1) at SDSS i,r,g', () => {
  // Schlegel, Finkbeiner & Davis (1998), ApJ 500, 525, Table 6: A_{i,r,g} / E(B-V) = [2.086, 2.751, 3.793].
  const sfd98 = [2.086 / 3.1, 2.751 / 3.1, 3.793 / 3.1];
  const ccm89 = SDSS_IRG_UM.map((lam) => ccm89AOverAv(lam, 3.1));

  for (const id of ['temet', 'cardelli'] as const) {
    const law = DUST_LAW_MAP[id];
    for (let idx = 0; idx < 3; idx++) {
      assert.ok(
        Math.abs(law.vec[idx] - sfd98[idx]) <= 0.001,
        `${id} band ${idx}: got ${law.vec[idx]}, expected SFD98 ${sfd98[idx].toFixed(4)}`,
      );
      assert.ok(
        Math.abs(law.vec[idx] - ccm89[idx]) <= 0.01,
        `${id} band ${idx}: got ${law.vec[idx]}, expected CCM89 ${ccm89[idx].toFixed(4)}`,
      );
    }
  }
  assert.deepEqual(DUST_LAW_MAP.temet.vec, DUST_LAW_MAP.cardelli.vec);
  assert.equal(DUST_LAW_MAP.cardelli.scat, 0);
  assert.ok(DUST_LAW_MAP.temet.scat > 0);
});

test('pei matches Pei (1992) Eq. 20 & Table 4 Milky Way (R_V = 3.08) at SDSS i,r,g', () => {
  const law = DUST_LAW_MAP.pei;
  const expected = SDSS_IRG_UM.map((lam) => pei1992MwAOverAv(lam));
  for (let idx = 0; idx < 3; idx++) {
    assert.ok(
      Math.abs(law.vec[idx] - expected[idx]) <= 0.001,
      `pei band ${idx}: got ${law.vec[idx]}, expected ${expected[idx].toFixed(4)}`,
    );
  }
  assert.equal(law.scat, 0);
});

test('every dust law has monotonic optical reddening (A_i < A_r < A_V < A_g), valid scat, and a literature source', () => {
  for (const law of DUST_LAWS) {
    const [ai, ar, ag] = law.vec;
    assert.ok(ai > 0 && ai < ar && ar < 1.0 && ag > 1.0, `${law.id}: non-monotonic optical extinction ${law.vec}`);
    assert.ok(Number.isFinite(law.scat) && law.scat >= 0 && law.scat <= 1, `${law.id}: invalid scat ${law.scat}`);
    assert.ok(law.source.trim().length >= 20, `${law.id}: missing literature source`);
  }
});

test('all four portal viewers carry the updated literature DUST_LAWS table', () => {
  const repoRoot = resolve(process.cwd(), '..');
  const expected = Object.fromEntries(DUST_LAWS.map((d) => [d.id, { vec: d.vec, scat: d.scat }]));
  for (const portal of ['cgm', 'icm', 'igm', 'ism']) {
    const src = readFileSync(resolve(repoRoot, `portals/${portal}/js/viewer3d.js`), 'utf8');
    const body = src.match(/const DUST_LAWS = (\{[\s\S]*?\n  \});/)?.[1] ?? '';
    // Evaluate the portal's own object literal instead of regex-parsing its fields.
    const table = new Function(`return ${body}`)() as Record<string, { vec: number[]; scat: number }>;
    const parsed = Object.fromEntries(Object.entries(table).map(([id, d]) => [id, { vec: d.vec, scat: d.scat }]));
    assert.deepEqual(parsed, expected, `portals/${portal}/js/viewer3d.js DUST_LAWS mismatch`);
  }
});
