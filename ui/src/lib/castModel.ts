import type { CosmicObject, EngineMode } from '../types';

/**
 * Cast-key part for the CLOUDY ionization model. Only live raycasts (local snapshot or
 * custom ray) use the model; hosted catalog spectra are precomputed, so they ignore it.
 */
export function castModelKey(
  engineMode: EngineMode,
  object: Pick<CosmicObject, 'id' | 'hdf5Path'>,
  customRay: boolean,
  model: string,
): string {
  const live =
    customRay || engineMode === 'rust-local' || Boolean(object.hdf5Path) || object.id.startsWith('native-');
  return live ? model : '';
}
