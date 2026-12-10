/** Messages between `volume2dProjectionClient.ts` and `volume2dProjectionWorker.ts`. */
import type {
  computeNestedVolumeProjection2D,
  computeVolumeProjection2D,
  Volume2DResult,
  VolumeCubeData,
} from '../lib/volume2dProjection';

export type Projection2DArgs = Parameters<typeof computeVolumeProjection2D>;
export type NestedProjection2DArgs = Parameters<typeof computeNestedVolumeProjection2D>;

/** A cube by key; `data` is present only when the worker does not hold it yet. */
export type CubeRef = { key: number; data?: VolumeCubeData };
export type Projection2DRequest = {
  kind?: 'single';
  id: number;
  cube: CubeRef;
  weight: CubeRef | null;
  /** `Projection2DArgs` with both cube slots set to null. */
  args: Projection2DArgs;
};
export type NestedProjection2DRequest = {
  kind: 'nested';
  id: number;
  coarseCube: CubeRef;
  fineCube: CubeRef;
  coarseWeight: CubeRef | null;
  fineWeight: CubeRef | null;
  /** `NestedProjection2DArgs` with all cube slots set to null. */
  args: NestedProjection2DArgs;
};
export type Projection2DWorkerMessage = Projection2DRequest | NestedProjection2DRequest;

export type Projection2DResponse =
  | { id: number; ok: true; result: Volume2DResult }
  | { id: number; ok: false; error: string };

/** Cubes kept per worker; a nested density-weighted job needs up to four (L0+Lk field & weight). */
export const RESIDENT_CUBES = 6;
