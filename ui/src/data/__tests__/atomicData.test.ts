import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { it } from 'node:test';
import { IONS_16 } from '../catalog';
import { ION_ATOMIC_TABLE } from '../../lib/kinematics';

// The backend synthesizes with ION_SPECS; the UI tables must carry the same lambda / f / Gamma.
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

it('UI atomic tables match the Rust ION_SPECS (Morton 2003)', () => {
  const rust = rustIonSpecs();
  assert.equal(rust.size, 16);
  assert.equal(rust.get('CIV')?.lambda, 1548.204);
  let checked = 0;
  for (const t of IONS_16) {
    const r = rust.get(t.ion);
    if (!r) continue;
    assert.deepEqual([t.wavelengthA, t.fOsc, t.gamma], [r.lambda, r.f, r.gamma], t.id);
    checked++;
  }
  for (const t of ION_ATOMIC_TABLE) {
    const r = rust.get(t.ion);
    if (!r || !IONS_16.some((i) => i.id === t.id)) continue;
    assert.deepEqual([t.lambda0A, t.fOsc, t.gammaS], [r.lambda, r.f, r.gamma], t.id);
    checked++;
  }
  assert.equal(checked, 28);
});
