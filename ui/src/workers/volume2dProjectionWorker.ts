/**
 * Runs `computeVolumeProjection2D` off the main thread for 2D Maps (a 256^3 column or weighted
 * projection takes 1.5 to 2.2 s, which froze the UI). Loaded by `volume2dProjectionClient.ts`.
 * Cubes stay resident here (small LRU mirrored by the client), so an axis or mode change posts no cube.
 */
import {
  computeNestedVolumeProjection2D,
  computeVolumeProjection2D,
  type VolumeCubeData,
} from '../lib/volume2dProjection';
import {
  RESIDENT_CUBES,
  type CubeRef,
  type NestedProjection2DArgs,
  type Projection2DArgs,
  type Projection2DResponse,
  type Projection2DWorkerMessage,
} from './volume2dProjectionProtocol';

const resident = new Map<number, VolumeCubeData>();

function take(ref: CubeRef): VolumeCubeData {
  const data = ref.data ?? resident.get(ref.key);
  if (!data) throw new Error(`cube ${ref.key} is not resident`);
  resident.delete(ref.key);
  resident.set(ref.key, data);
  while (resident.size > RESIDENT_CUBES) resident.delete(resident.keys().next().value!);
  return data;
}

const scope = self as unknown as {
  onmessage: ((ev: MessageEvent<Projection2DWorkerMessage>) => void) | null;
  postMessage: (msg: Projection2DResponse, transfer?: Transferable[]) => void;
};

scope.onmessage = (ev) => {
  const msg = ev.data;
  const { id } = msg;
  try {
    if (msg.kind === 'nested') {
      const a = [...msg.args] as NestedProjection2DArgs;
      a[0] = take(msg.coarseCube);
      a[6] = take(msg.fineCube);
      a[14] = msg.coarseWeight ? take(msg.coarseWeight) : null;
      a[15] = msg.fineWeight ? take(msg.fineWeight) : null;
      const result = computeNestedVolumeProjection2D(...a);
      scope.postMessage({ id, ok: true, result }, [result.values.buffer]);
      return;
    }
    const a = [...msg.args] as Projection2DArgs;
    a[0] = take(msg.cube);
    a[8] = msg.weight ? take(msg.weight) : null;
    const result = computeVolumeProjection2D(...a);
    scope.postMessage({ id, ok: true, result }, [result.values.buffer]);
  } catch (err) {
    scope.postMessage({ id, ok: false, error: err instanceof Error ? err.message : String(err) });
  }
};
