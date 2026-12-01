import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { VolumeDecodeClient } from '../volumeDecodeClient';

class MockWorker {
  static instances: MockWorker[] = [];
  static throwOnPostMessage: Error | null = null;

  onmessage: ((ev: MessageEvent) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  onmessageerror: ((ev: MessageEvent) => void) | null = null;
  terminated = false;
  posted: Array<{ msg: unknown; transfer?: Transferable[] }> = [];

  constructor() {
    MockWorker.instances.push(this);
  }

  postMessage(msg: unknown, transfer?: Transferable[]): void {
    if (MockWorker.throwOnPostMessage) {
      throw MockWorker.throwOnPostMessage;
    }
    this.posted.push({ msg, transfer });
  }

  terminate(): void {
    this.terminated = true;
  }
}

describe('VolumeDecodeClient lifecycle hardening', () => {
  let prevWorker: unknown;

  beforeEach(() => {
    prevWorker = (globalThis as Record<string, unknown>).Worker;
    MockWorker.instances = [];
    MockWorker.throwOnPostMessage = null;
    (globalThis as Record<string, unknown>).Worker = MockWorker;
  });

  afterEach(() => {
    (globalThis as Record<string, unknown>).Worker = prevWorker;
  });

  it('registers onmessageerror and degrades cleanly to synchronous fallback when deserialization fails', async () => {
    const client = new VolumeDecodeClient();
    assert.equal(client.warmup(), true);
    assert.equal(MockWorker.instances.length, 1);
    const worker = MockWorker.instances[0];
    assert.equal(typeof worker.onmessageerror, 'function');

    const raw = new Float32Array(8).fill(1.5);
    const pendingPromise = client.decodeVolumeBuffer(raw.buffer, { encoding: 'f32' });
    assert.equal(worker.posted.length, 1);

    // Trigger onmessageerror while job is in flight; buffer is still intact so client falls back synchronously
    worker.onmessageerror!({} as MessageEvent);
    const result = await pendingPromise;
    assert.equal(result.dim, 2);
    assert.equal(worker.terminated, true);
    assert.equal(client.getTelemetry().workerEnabled, false);
    assert.equal(client.getTelemetry().fallbackUsed, true);
  });

  it('cleans up pending map when postMessage throws synchronously for both volume and SVO decode', async () => {
    const client = new VolumeDecodeClient();
    assert.equal(client.warmup(), true);
    MockWorker.throwOnPostMessage = new Error('DataCloneError: buffer detached');

    const volBuf = new Float32Array(8).fill(2.0).buffer;
    const volRes = await client.decodeVolumeBuffer(volBuf, { encoding: 'f32' });
    assert.equal(volRes.dim, 2);
    // Internal pending map must be empty (no leaked PendingJob closure)
    assert.equal((client as unknown as { pending: Map<number, unknown> }).pending.size, 0);

    const svoBuf = new Uint8Array(8).fill(128).buffer;
    const svoRes = await client.decodeSvoBrickBuffer(svoBuf, {
      paddedDim: 2,
      minVal: 0,
      maxVal: 1,
    });
    assert.equal(svoRes.paddedDim, 2);
    assert.equal((client as unknown as { pending: Map<number, unknown> }).pending.size, 0);
  });

  it('rejects in-flight promises on dispose() and allows subsequent re-initialization via warmup()', async () => {
    const client = new VolumeDecodeClient();
    assert.equal(client.warmup(), true);
    assert.equal(MockWorker.instances.length, 1);

    const volBuf = new Float32Array(8).fill(1.0).buffer;
    const svoBuf = new Uint8Array(8).fill(64).buffer;
    const pVol = client.decodeVolumeBuffer(volBuf, { encoding: 'f32' });
    const pSvo = client.decodeSvoBrickBuffer(svoBuf, { paddedDim: 2, minVal: 0, maxVal: 1 });

    client.dispose();

    await assert.rejects(pVol, /disposed/i);
    await assert.rejects(pSvo, /disposed/i);
    assert.equal(MockWorker.instances[0].terminated, true);
    assert.equal(client.getTelemetry().workerEnabled, false);

    // Re-initialization after dispose must spawn a fresh Worker
    assert.equal(client.warmup(), true);
    assert.equal(MockWorker.instances.length, 2);
    assert.equal(client.getTelemetry().workerEnabled, true);
    client.dispose();
  });
});
