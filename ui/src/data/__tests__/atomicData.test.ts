import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { it } from 'node:test';
import { SPECTRA_LINE_CATALOG } from '../catalog';
import { ION_ATOMIC_TABLE } from '../../lib/kinematics';

// The backend synthesizes with ION_SPECS; the UI and portal WASM tables must carry the same lambda / f / Gamma.
function rustIonSpecs(): Map<string, { lambda: number; f: number; gamma: number }> {
  const src = readFileSync(resolve(process.cwd(), '../crates/cgs-core/src/ionization.rs'), 'utf8');
  const table = src.slice(src.indexOf('pub const ION_SPECS'), src.indexOf('impl IonId'));
  const out = new Map<string, { lambda: number; f: number; gamma: number }>();
  const re = /name: "(\w+)",[\s\S]*?lambda_a: ([\d.e+-]+),[\s\S]*?f_osc: ([\d.e+-]+),[\s\S]*?gamma_s: ([\d.e+-]+),/g;
  for (const m of table.matchAll(re)) {
    out.set(m[1], { lambda: Number(m[2]), f: Number(m[3]), gamma: Number(m[4]) });
  }
  return out;
}

function fastVizDefaultAtoms(): Array<{ key: string; lambda: number; f: number; gamma: number }> {
  const src = readFileSync(resolve(process.cwd(), '../portals/shared/js/fast_viz_wasm.js'), 'utf8');
  const start = src.indexOf('DEFAULT_ATOMS');
  assert.ok(start >= 0, 'DEFAULT_ATOMS not found in portals/shared/js/fast_viz_wasm.js');
  const end = src.indexOf(']);', start);
  assert.ok(end > start, 'DEFAULT_ATOMS closing bracket not found');
  const block = src.slice(start, end);
  const re = /key:\s*"(\w+)",\s*lam0_A:\s*([\d.e+-]+),\s*f:\s*([\d.e+-]+),\s*gamma_s:\s*([\d.e+-]+),/g;
  const out: Array<{ key: string; lambda: number; f: number; gamma: number }> = [];
  for (const m of block.matchAll(re)) {
    out.push({ key: m[1], lambda: Number(m[2]), f: Number(m[3]), gamma: Number(m[4]) });
  }
  return out;
}

it('UI atomic tables match the Rust ION_SPECS (Morton 2003)', () => {
  const rust = rustIonSpecs();
  assert.equal(rust.size, 16);
  // Literal pins against Morton (2003, ApJS 149, 205) Table 2:
  assert.equal(rust.get('CIV')?.lambda, 1548.204);
  assert.equal(rust.get('FeII')?.gamma, 2.70e8);
  assert.equal(rust.get('SiII')?.gamma, 2.95e9);
  assert.equal(rust.get('SiIII')?.gamma, 2.48e9);
  assert.equal(rust.get('CIII')?.gamma, 1.76e9);
  let checked = 0;
  // The 16 plus O I and Fe II (the picker prints their wavelength and f): every engine ion is covered.
  for (const t of SPECTRA_LINE_CATALOG) {
    const r = rust.get(t.ion);
    if (!r) continue;
    assert.deepEqual([t.wavelengthA, t.fOsc, t.gamma], [r.lambda, r.f, r.gamma], t.id);
    checked++;
  }
  for (const t of ION_ATOMIC_TABLE) {
    const r = rust.get(t.ion);
    if (!r || !SPECTRA_LINE_CATALOG.some((i) => i.id === t.id)) continue;
    assert.deepEqual([t.lambda0A, t.fOsc, t.gammaS], [r.lambda, r.f, r.gamma], t.id);
    checked++;
  }
  assert.equal(checked, 32);
  assert.deepEqual(
    SPECTRA_LINE_CATALOG.filter((t) => !rust.has(t.ion)).map((t) => t.id),
    ['MgX_610', 'NeIX_13.45'],
    'only the two UI-only lines lack an engine ion',
  );
});

it('portals/shared/js/fast_viz_wasm.js DEFAULT_ATOMS matches Rust ION_SPECS (Morton 2003 / Verner+ 1996)', () => {
  const rust = rustIonSpecs();
  const atoms = fastVizDefaultAtoms();
  const expectedOrder = [
    'HI', 'MgII', 'SiII', 'CII', 'SiIII', 'CIII', 'SiIV', 'CIV', 'NV', 'OVI', 'NeVIII', 'OVII',
  ];
  assert.deepEqual(
    atoms.map((a) => a.key),
    expectedOrder,
    'DEFAULT_ATOMS key order must match WASM_ION_KEYS',
  );
  for (const atom of atoms) {
    const r = rust.get(atom.key);
    assert.ok(r, `Missing ${atom.key} in Rust ION_SPECS`);
    assert.deepEqual(
      [atom.lambda, atom.f, atom.gamma],
      [r.lambda, r.f, r.gamma],
      `DEFAULT_ATOMS[${atom.key}] drifted from ION_SPECS`,
    );
  }
  // Literal pins for entries corrected from Trident 1.4.2 to Morton (2003, ApJS 149, 205) Table 2
  // and Verner, Verner & Ferland (1996, ADNDT 64, 1) for O VII:
  const byKey = new Map(atoms.map((a) => [a.key, a]));
  assert.deepEqual(byKey.get('HI'), { key: 'HI', lambda: 1215.6701, f: 0.4164, gamma: 6.265e8 });
  assert.deepEqual(byKey.get('CIII'), { key: 'CIII', lambda: 977.0201, f: 0.757, gamma: 1.76e9 });
  assert.deepEqual(byKey.get('SiIV'), { key: 'SiIV', lambda: 1393.7602, f: 0.513, gamma: 8.80e8 });
  assert.deepEqual(byKey.get('CIV'), { key: 'CIV', lambda: 1548.204, f: 0.1899, gamma: 2.643e8 });
  assert.deepEqual(byKey.get('OVI'), { key: 'OVI', lambda: 1031.9261, f: 0.1325, gamma: 4.149e8 });
  assert.deepEqual(byKey.get('OVII'), { key: 'OVII', lambda: 21.6019, f: 0.696, gamma: 3.31e12 });
});
