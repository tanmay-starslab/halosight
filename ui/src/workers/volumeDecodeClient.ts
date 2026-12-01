/**
 * Zero-Copy Transferable Client for `volumeDecodeWorker.ts` with Synchronous Fallback (Wave 58C).
 *
 * Exposes real-time offload telemetry (`workerEnabled`, `jobsCompleted`, `totalBytesDecoded`,
 * `lastDecodeMs`, `avgDecodeMs`, `fallbackUsed`) for `PerfProfilerModal` and diagnostics.
 */

import {
  decodeSvoBrickBufferCore,
  decodeVolumeBufferCore,
  type DecodeSvoBrickOptions,
  type DecodeVolumeOptions,
  type DecodedSvoBrickResult,
  type DecodedVolumeBufferResult,
} from './volumeDecodeCore';
import type { VolumeWorkerRequest, VolumeWorkerResponse } from './volumeDecodeWorker';

export type {
  DecodeSvoBrickOptions,
  DecodeVolumeOptions,
  DecodedLevelPayload,
  DecodedSvoBrickResult,
  DecodedVolumeBufferResult,
} from './volumeDecodeCore';

export interface VolumeDecodeTelemetry {
  workerEnabled: boolean;
  jobsCompleted: number;
  totalBytesDecoded: number;
  lastDecodeMs: number;
  avgDecodeMs: number;
  fallbackUsed: boolean;
}

interface PendingJob {
  resolve: (value: DecodedVolumeBufferResult | DecodedSvoBrickResult) => void;
  reject: (reason?: unknown) => void;
  bytes: number;
  t0: number;
}

class VolumeDecodeDisposedError extends Error {
  constructor() {
    super('VolumeDecodeClient disposed');
    this.name = 'VolumeDecodeDisposedError';
  }
}

export class VolumeDecodeClient {
  private worker: Worker | null = null;
  private workerEnabled = false;
  private fallbackUsed = false;
  private initialized = false;
  private nextId = 1;
  private pending = new Map<number, PendingJob>();

  private jobsCompleted = 0;
  private totalBytesDecoded = 0;
  private totalDecodeMs = 0;
  private lastDecodeMs = 0;

  /**
   * Eagerly instantiate the ESM WebWorker if supported in this runtime.
   * Gracefully falls back to synchronous decoding if `Worker` is unavailable or blocked.
   */
  public warmup(): boolean {
    if (this.initialized) return this.workerEnabled;
    this.initialized = true;

    if (typeof Worker === 'undefined') {
      this.workerEnabled = false;
      this.fallbackUsed = true;
      return false;
    }

    try {
      const worker = new Worker(new URL('./volumeDecodeWorker.ts', import.meta.url), {
        type: 'module',
      });
      worker.onmessage = (ev: MessageEvent<VolumeWorkerResponse>) => {
        const msg = ev.data;
        if (!msg) return;
        const job = this.pending.get(msg.id);
        if (!job) return;
        this.pending.delete(msg.id);

        if (msg.ok) {
          const elapsed = Math.max(0.01, performance.now() - job.t0);
          this.recordStats(job.bytes, elapsed);
          job.resolve(msg.result);
        } else {
          job.reject(new Error(msg.error));
        }
      };
      worker.onerror = () => {
        // Degrade cleanly to synchronous fallback if worker script fails at runtime.
        this.handleWorkerFailure('Volume decode WebWorker errored; falling back to main thread');
      };
      worker.onmessageerror = () => {
        // Degrade cleanly if worker message deserialization fails.
        this.handleWorkerFailure(
          'Volume decode WebWorker message deserialization failed; falling back to main thread',
        );
      };

      this.worker = worker;
      this.workerEnabled = true;
      return true;
    } catch {
      this.worker = null;
      this.workerEnabled = false;
      this.fallbackUsed = true;
      return false;
    }
  }

  private handleWorkerFailure(reason: string): void {
    this.workerEnabled = false;
    this.fallbackUsed = true;
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    const err = new Error(reason);
    for (const [, job] of this.pending) {
      job.reject(err);
    }
    this.pending.clear();
  }

  private recordStats(bytes: number, elapsedMs: number): void {
    this.jobsCompleted++;
    this.totalBytesDecoded += bytes;
    this.lastDecodeMs = elapsedMs;
    this.totalDecodeMs += elapsedMs;
  }

  /**
   * Decode a binary 3D volume cube buffer (`f32`, `u8`, or `CGS3`) off the main thread using
   * zero-copy `ArrayBuffer` transfer. Note: `buffer` is neutered/transferred when worker is active.
   */
  public async decodeVolumeBuffer(
    buffer: ArrayBuffer,
    options: DecodeVolumeOptions = {},
  ): Promise<DecodedVolumeBufferResult> {
    if (!this.initialized) {
      this.warmup();
    }

    if (this.worker && this.workerEnabled) {
      const id = this.nextId++;
      const bytes = buffer.byteLength;
      const t0 = performance.now();
      try {
        const result = await new Promise<DecodedVolumeBufferResult>((resolve, reject) => {
          this.pending.set(id, {
            resolve: (val) => resolve(val as DecodedVolumeBufferResult),
            reject,
            bytes,
            t0,
          });
          const req: VolumeWorkerRequest = {
            id,
            kind: 'decodeVolume',
            buffer,
            options,
          };
          try {
            this.worker!.postMessage(req, [buffer]);
          } catch (postErr) {
            this.pending.delete(id);
            reject(postErr);
          }
        });
        return result;
      } catch (err) {
        // If the buffer was not detached (postMessage failed before transfer), fall back synchronously
        if (!(err instanceof VolumeDecodeDisposedError) && buffer.byteLength > 0) {
          this.fallbackUsed = true;
          const tSync = performance.now();
          const res = decodeVolumeBufferCore(buffer, options);
          this.recordStats(buffer.byteLength, Math.max(0.01, performance.now() - tSync));
          return res;
        }
        throw err;
      }
    }

    this.fallbackUsed = true;
    const t0 = performance.now();
    const res = decodeVolumeBufferCore(buffer, options);
    this.recordStats(buffer.byteLength, Math.max(0.01, performance.now() - t0));
    return res;
  }

  /**
   * Decode a quantized SVO ghost-apron brick payload off the main thread using zero-copy transfer.
   */
  public async decodeSvoBrickBuffer(
    buffer: ArrayBuffer,
    options: DecodeSvoBrickOptions,
  ): Promise<DecodedSvoBrickResult> {
    if (!this.initialized) {
      this.warmup();
    }

    if (this.worker && this.workerEnabled) {
      const id = this.nextId++;
      const bytes = buffer.byteLength;
      const t0 = performance.now();
      try {
        const result = await new Promise<DecodedSvoBrickResult>((resolve, reject) => {
          this.pending.set(id, {
            resolve: (val) => resolve(val as DecodedSvoBrickResult),
            reject,
            bytes,
            t0,
          });
          const req: VolumeWorkerRequest = {
            id,
            kind: 'decodeSvoBrick',
            buffer,
            options,
          };
          try {
            this.worker!.postMessage(req, [buffer]);
          } catch (postErr) {
            this.pending.delete(id);
            reject(postErr);
          }
        });
        return result;
      } catch (err) {
        if (!(err instanceof VolumeDecodeDisposedError) && buffer.byteLength > 0) {
          this.fallbackUsed = true;
          const tSync = performance.now();
          const res = decodeSvoBrickBufferCore(buffer, options);
          this.recordStats(buffer.byteLength, Math.max(0.01, performance.now() - tSync));
          return res;
        }
        throw err;
      }
    }

    this.fallbackUsed = true;
    const t0 = performance.now();
    const res = decodeSvoBrickBufferCore(buffer, options);
    this.recordStats(buffer.byteLength, Math.max(0.01, performance.now() - t0));
    return res;
  }

  public getTelemetry(): VolumeDecodeTelemetry {
    return {
      workerEnabled: this.workerEnabled,
      jobsCompleted: this.jobsCompleted,
      totalBytesDecoded: this.totalBytesDecoded,
      lastDecodeMs: this.lastDecodeMs,
      avgDecodeMs:
        this.jobsCompleted > 0 ? this.totalDecodeMs / this.jobsCompleted : 0,
      fallbackUsed: this.fallbackUsed,
    };
  }

  public dispose(): void {
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    this.workerEnabled = false;
    this.initialized = false;
    const err = new VolumeDecodeDisposedError();
    for (const [, job] of this.pending) {
      job.reject(err);
    }
    this.pending.clear();
  }
}

export const volumeDecodeClient = new VolumeDecodeClient();

declare global {
  interface Window {
    __cgsVolumeDecodeTelemetry?: () => VolumeDecodeTelemetry;
  }
}

if (typeof window !== 'undefined') {
  window.__cgsVolumeDecodeTelemetry = () => volumeDecodeClient.getTelemetry();
}
