import { getIonAtomicLine } from '../../lib/kinematics';
import type { IonSpectrum } from '../../types';

/** Columns below this are printed as a bound: no line of theirs could ever be seen. */
const NO_GAS_LOGN = 10;

export function columnValue(spec: IonSpectrum, digits: number): string {
  return spec.logNTotal >= NO_GAS_LOGN ? spec.logNTotal.toFixed(digits) : `< ${NO_GAS_LOGN}`;
}

/** Column on a panel, longest form first. "gas" marks the simulated gas's own column, not one measured from the spectrum. */
export function columnLabels(spec: IonSpectrum, digits: number): string[] {
  const n = columnValue(spec, digits);
  const gas = spec.gasLogN ? 'gas ' : '';
  return [`${gas}log₁₀ N ${n}`, `${gas}N ${n}`, `N ${n}`];
}

/** The gas would absorb at least 10 percent spread over 200 km/s, and the drawn window shows at most the edge of it. */
export function absorbsOutsideWindow(spec: IonSpectrum): boolean {
  const flux = spec.intrinsic.length > 0 ? spec.intrinsic : spec.voigtFit;
  if (!spec.gasLogN || flux.length === 0) return false;
  const atom = spec.atom ? { f: spec.atom.f, lam: spec.atom.lam0_A } : lineOf(spec);
  const tau = (1.4975e-15 * 10 ** spec.gasLogN * atom.f * atom.lam) / 200;
  if (tau < 0.1) return false;
  const expected = 1 - Math.exp(-tau);
  for (const f of flux) if (1 - f > 0.25 * expected) return false;
  return true;
}

function lineOf(spec: IonSpectrum): { f: number; lam: number } {
  const a = getIonAtomicLine(spec.ionId, spec.wavelengthA);
  return { f: a.fOsc, lam: a.lambda0A };
}
