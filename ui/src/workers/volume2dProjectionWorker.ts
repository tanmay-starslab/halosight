/**
 * Runs `computeVolumeProjection2D` off the main thread for 2D Maps (a 256^3 column or weighted
 * projection takes 1.5 to 2.2 s, which froze the UI). Loaded by `volume2dProjectionClient.ts`.
 * Cubes stay resident here (small LRU mirrored by the client), so an axis or mode change posts no cube.
 */
import { computeVolumeProjection2D, type VolumeCubeData } from '../lib/volume2dProjection';
import {
  RESIDENT_CUBES,
  type CubeRef,
  type Projection2DArgs,
  type Projection2DRequest,
  type Projection2DResponse,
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
  onmessage: ((ev: MessageEvent<Projection2DRequest>) => void) | null;
  postMessage: (msg: Projection2DResponse, transfer?: Transferable[]) => void;
};

scope.onmessage = (ev) => {
  const { id, cube, weight, args } = ev.data;
  try {
    const a = [...args] as Projection2DArgs;
    a[0] = take(cube);
    a[8] = weight ? take(weight) : null;
    const result = computeVolumeProjection2D(...a);
    scope.postMessage({ id, ok: true, result }, [result.values.buffer]);
  } catch (err) {
    scope.postMessage({ id, ok: false, error: err instanceof Error ? err.message : String(err) });
  }
};
