/** Messages between `volume2dProjectionClient.ts` and `volume2dProjectionWorker.ts`. */
import type { computeVolumeProjection2D, Volume2DResult, VolumeCubeData } from '../lib/volume2dProjection';

export type Projection2DArgs = Parameters<typeof computeVolumeProjection2D>;
/** A cube by key; `data` is present only when the worker does not hold it yet. */
export type CubeRef = { key: number; data?: VolumeCubeData };
export type Projection2DRequest = {
  id: number;
  cube: CubeRef;
  weight: CubeRef | null;
  /** `Projection2DArgs` with both cube slots set to null. */
  args: Projection2DArgs;
};
export type Projection2DResponse =
  | { id: number; ok: true; result: Volume2DResult }
  | { id: number; ok: false; error: string };

/** Cubes kept per worker; a job needs at most two (field + nH weight). */
export const RESIDENT_CUBES = 3;
