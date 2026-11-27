/**
 * Off-Main-Thread ESM WebWorker for 3D Binary Volume Cubes & SVO Ghost-Apron Bricks (Wave 58C).
 *
 * Bundled cleanly by Vite via:
 *   `new Worker(new URL('./volumeDecodeWorker.ts', import.meta.url), { type: 'module' })`
 *
 * Uses zero-copy transferable `ArrayBuffer`s in both directions to avoid main-thread GC stalls
 * while parsing large `f32`/`u8`/`CGS3` volume cubes and adaptive SVO brick payloads.
 */

import {
  decodeSvoBrickBufferCore,
  decodeVolumeBufferCore,
  type DecodeSvoBrickOptions,
  type DecodeVolumeOptions,
  type DecodedSvoBrickResult,
  type DecodedVolumeBufferResult,
} from './volumeDecodeCore';

export type VolumeWorkerRequest =
  | {
      id: number;
      kind: 'decodeVolume';
      buffer: ArrayBuffer;
      options: DecodeVolumeOptions;
    }
  | {
      id: number;
      kind: 'decodeSvoBrick';
      buffer: ArrayBuffer;
      options: DecodeSvoBrickOptions;
    };

export type VolumeWorkerResponse =
  | {
      id: number;
      kind: 'decodeVolume';
      ok: true;
      result: DecodedVolumeBufferResult;
    }
  | {
      id: number;
      kind: 'decodeSvoBrick';
      ok: true;
      result: DecodedSvoBrickResult;
    }
  | {
      id: number;
      kind: 'decodeVolume' | 'decodeSvoBrick';
      ok: false;
      error: string;
    };

interface WorkerGlobalLike {
  onmessage: ((ev: MessageEvent<VolumeWorkerRequest>) => void) | null;
  postMessage: (message: VolumeWorkerResponse, transfer?: Transferable[]) => void;
}

const workerScope = self as unknown as WorkerGlobalLike;

workerScope.onmessage = (event: MessageEvent<VolumeWorkerRequest>) => {
  const msg = event.data;
  if (!msg) return;

  try {
    if (msg.kind === 'decodeVolume') {
      const result = decodeVolumeBufferCore(msg.buffer, msg.options);
      const transfers: Transferable[] = [];
      for (const lv of result.levels) {
        transfers.push(lv.data.buffer, lv.histogram.buffer);
        if (lv.packedU8) {
          transfers.push(lv.packedU8.buffer);
        }
      }
      workerScope.postMessage(
        { id: msg.id, kind: 'decodeVolume', ok: true, result },
        transfers,
      );
      return;
    }

    if (msg.kind === 'decodeSvoBrick') {
      const result = decodeSvoBrickBufferCore(msg.buffer, msg.options);
      const transfers: Transferable[] = [
        result.normalizedF32.buffer,
        result.quantizedU8.buffer,
        result.histogram.buffer,
      ];
      workerScope.postMessage(
        { id: msg.id, kind: 'decodeSvoBrick', ok: true, result },
        transfers,
      );
    }
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    workerScope.postMessage({
      id: msg.id,
      kind: msg.kind,
      ok: false,
      error,
    });
  }
};
