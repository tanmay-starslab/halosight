/**
 * Off-main-thread `computeVolumeProjection2D` for 2D Maps. One job at a time: a new job (or an abort)
 * terminates the running worker, so a superseded 2 s projection never delays the next one.
 * A cube is sent once per worker as a transferred copy (the caller keeps its own cached cube) and then
 * stays resident there; the client mirrors the worker's LRU so later axis/mode changes send only keys.
 * Falls back to the main thread where `Worker` is unavailable (unit tests, blocked workers).
 */
import {
  computeNestedVolumeProjection2D,
  computeVolumeProjection2D,
  type Volume2DResult,
  type VolumeCubeData,
} from '../lib/volume2dProjection';
import {
  RESIDENT_CUBES,
  type CubeRef,
  type NestedProjection2DArgs,
  type NestedProjection2DRequest,
  type Projection2DArgs,
  type Projection2DRequest,
  type Projection2DResponse,
  type Projection2DWorkerMessage,
} from './volume2dProjectionProtocol';

// shortcut: one module-wide job slot, so two FitsWorkspace instances would cancel each other; main.ts creates one.
let worker: Worker | null = null;
let workerBroken = false;
let nextId = 1;
let running: { id: number; reject: (e: unknown) => void } | null = null;
/** Keys the current worker holds, least recently used first (same order and cap as the worker's Map). */
let residentKeys: number[] = [];
const cubeKeys = new WeakMap<object, number>();
let nextCubeKey = 1;

function abortError(): DOMException {
  return new DOMException('Aborted', 'AbortError');
}

function dropWorker(): void {
  worker?.terminate();
  worker = null;
  residentKeys = [];
}

function killRunning(): void {
  if (!running) return;
  running.reject(abortError());
  running = null;
  dropWorker();
}

function spawn(): Worker | null {
  if (workerBroken || typeof Worker === 'undefined') return null;
  try {
    return new Worker(new URL('./volume2dProjectionWorker.ts', import.meta.url), { type: 'module' });
  } catch {
    workerBroken = true;
    return null;
  }
}

function cubeRef(data: VolumeCubeData, transfer: Transferable[]): CubeRef {
  let key = cubeKeys.get(data as object);
  if (key === undefined) cubeKeys.set(data as object, (key = nextCubeKey++));
  const at = residentKeys.indexOf(key);
  const ref: CubeRef = { key };
  if (at >= 0) {
    residentKeys.splice(at, 1);
  } else if (data instanceof Float32Array || data instanceof Uint8Array) {
    const copy = data.slice(); // memcpy + transfer is several times cheaper than a structured clone
    transfer.push(copy.buffer);
    ref.data = copy;
  } else {
    ref.data = data;
  }
  residentKeys.push(key);
  while (residentKeys.length > RESIDENT_CUBES) residentKeys.shift();
  return ref;
}

function runWorkerJob(
  buildMessage: (id: number, transfer: Transferable[]) => Projection2DWorkerMessage,
  fallbackInline: () => Volume2DResult,
  signal?: AbortSignal,
): Promise<Volume2DResult> {
  if (signal?.aborted) return Promise.reject(abortError());
  killRunning();
  worker ??= spawn();
  const w = worker;
  if (!w) return Promise.resolve().then(fallbackInline);
  const id = nextId++;
  return new Promise<Volume2DResult>((resolve, reject) => {
    const finish = () => {
      if (running?.id === id) running = null;
      signal?.removeEventListener('abort', onAbort);
    };
    const onAbort = () => {
      if (running?.id === id) killRunning();
    };
    running = { id, reject: (e) => (finish(), reject(e)) };
    signal?.addEventListener('abort', onAbort, { once: true });
    w.onmessage = (ev: MessageEvent<Projection2DResponse>) => {
      if (ev.data?.id !== id) return;
      finish();
      if (ev.data.ok) {
        resolve(ev.data.result);
      } else {
        if (worker === w) residentKeys = []; // out of sync: resend cubes next time
        reject(new Error(ev.data.error));
      }
    };
    w.onerror = (ev) => {
      ev.preventDefault?.();
      // The worker script failed to load or crashed: finish this job on the main thread, stop spawning.
      workerBroken = true;
      if (worker === w) dropWorker();
      else w.terminate();
      finish();
      try {
        resolve(fallbackInline());
      } catch (err) {
        reject(err);
      }
    };
    const transfer: Transferable[] = [];
    const msg = buildMessage(id, transfer);
    w.postMessage(msg, transfer);
  });
}

export function projectVolume2DOffThread(args: Projection2DArgs, signal?: AbortSignal): Promise<Volume2DResult> {
  return runWorkerJob(
    (id, transfer) => {
      const cube = cubeRef(args[0], transfer);
      const weight = args[8] ? cubeRef(args[8], transfer) : null;
      const rest = [...args] as Projection2DArgs;
      rest[0] = null as unknown as VolumeCubeData;
      rest[8] = null;
      const msg: Projection2DRequest = { id, cube, weight, args: rest };
      return msg;
    },
    () => computeVolumeProjection2D(...args),
    signal,
  );
}

export function projectNestedVolume2DOffThread(
  args: NestedProjection2DArgs,
  signal?: AbortSignal,
): Promise<Volume2DResult> {
  return runWorkerJob(
    (id, transfer) => {
      const coarseCube = cubeRef(args[0], transfer);
      const fineCube = cubeRef(args[6], transfer);
      const coarseWeight = args[14] ? cubeRef(args[14], transfer) : null;
      const fineWeight = args[15] ? cubeRef(args[15], transfer) : null;
      const rest = [...args] as NestedProjection2DArgs;
      rest[0] = null as unknown as VolumeCubeData;
      rest[6] = null as unknown as VolumeCubeData;
      rest[14] = null;
      rest[15] = null;
      const msg: NestedProjection2DRequest = {
        kind: 'nested',
        id,
        coarseCube,
        fineCube,
        coarseWeight,
        fineWeight,
        args: rest,
      };
      return msg;
    },
    () => computeNestedVolumeProjection2D(...args),
    signal,
  );
}

/** Stop the running projection, if any (its promise rejects with AbortError). */
export function cancelVolume2DProjection(): void {
  killRunning();
}

/** Stop any job and free the worker with its resident cubes. */
export function disposeVolume2DProjection(): void {
  killRunning();
  dropWorker();
}
