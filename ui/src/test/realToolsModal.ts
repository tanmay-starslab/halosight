/**
 * Mounted check for the Wave 3c/3d "real tools" bar inside a toolkit modal: opens the real modal in
 * happy-dom with a recording fetch stub and asserts on the rendered bar, the requests it sends and
 * the notifications it raises, instead of grepping the modal source.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { withDom } from './domHarness';
import { invalidateStatusCaches } from '../api/coreClient';

export interface RealToolsModalCase {
  file: string;
  toolkit: string;
  group: string;
  /** Run Upstream is disabled until a file is loaded. */
  needsUpload?: boolean;
  /** Lab route the window's own problem goes to; the bar's route below then only serves a loaded file. */
  ownRun?: string;
  /** `/api/<family>/upstream-run` path the bar posts to. */
  runPath: string;
  create: (onNotify: (msg: string) => void) => { el?: HTMLElement; open?: () => void; close?: (o?: { silent?: boolean }) => void };
}

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const tick = (ms = 10): Promise<void> => new Promise((r) => setTimeout(r, ms));

export async function mountRealToolsModal(
  c: RealToolsModalCase,
  fn: (ctx: {
    root: HTMLElement;
    bar: HTMLElement;
    requests: { path: string; body: Record<string, unknown> }[];
    notes: string[];
    blobCount: () => number;
  }) => Promise<void>,
): Promise<void> {
  await withDom(async ({ document }) => {
    invalidateStatusCaches();
    const requests: { path: string; body: Record<string, unknown> }[] = [];
    const notes: string[] = [];
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input instanceof Request ? input.url : input).replace(/^https?:\/\/[^/]+/, '').split('?')[0];
      let body: Record<string, unknown> = {};
      try {
        body = JSON.parse(String(init?.body ?? '{}'));
      } catch {
        // non-JSON bodies are irrelevant here
      }
      requests.push({ path, body });
      if (path === '/api/envs') return json({ uv: true, groups: [{ id: c.group, state: 'ready' }] });
      if (path.endsWith('/inspect-upload')) return json({ filename: 'data.csv', format: 'csv', warnings: [] });
      if (path.endsWith('/upstream-run')) {
        return json({ engine_mode: 'upstream', upstream_available: true, env_group: c.group, packages: [], warnings: [], result: { engine: c.toolkit } });
      }
      return json({ error: 'not found' }, 404);
    }) as typeof fetch;
    let blobs = 0;
    const origCreate = URL.createObjectURL;
    URL.createObjectURL = ((b: Blob) => {
      blobs++;
      return origCreate ? origCreate.call(URL, b) : 'blob:test';
    }) as typeof URL.createObjectURL;
    const modal = c.create((m) => notes.push(m));
    try {
      if (modal.el && !modal.el.isConnected) document.body.appendChild(modal.el);
      modal.open?.();
      await tick(30);
      const bar = document.body.querySelector<HTMLElement>(`[data-realtools-bar="${c.toolkit}"]`);
      assert.ok(bar, `${c.file}: bar for '${c.toolkit}' must render inside the open modal`);
      await fn({ root: document.body, bar, requests, notes, blobCount: () => blobs });
    } finally {
      try {
        modal.close?.({ silent: true });
      } catch {
        // best-effort teardown
      }
      await tick(0);
      globalThis.fetch = origFetch;
      URL.createObjectURL = origCreate;
    }
  });
}

/** Load a file in a real-tools bar, as the file picker does; the caller's fetch answers inspect-upload. */
export async function uploadToBar(bar: HTMLElement, name = 'data.csv'): Promise<void> {
  const input = bar.querySelector<HTMLInputElement>('[data-rt-file]')!;
  Object.defineProperty(input, 'files', { configurable: true, value: [new File(['x,y\n1,2\n'], name)] });
  input.dispatchEvent(new Event('change'));
  await tick(30);
}

/** Shared assertions for every modal that hosts a real-tools bar. */
export async function assertRealToolsModal(c: RealToolsModalCase): Promise<void> {
  await mountRealToolsModal(c, async ({ root, bar, requests, notes, blobCount }) => {
    // refreshEnvStatus ran on open and resolved this modal's own env group
    assert.ok(requests.some((r) => r.path === '/api/envs'), `${c.file}: must refresh managed env status on open`);
    assert.match(bar.querySelector('[data-rt-env-meta]')?.textContent ?? '', new RegExp(`Managed ${c.group} env ready`));
    // A lab that only reads files cannot run upstream before it has one, and says so
    const run0 = bar.querySelector('[data-rt-run-upstream]') as HTMLButtonElement;
    const need = bar.querySelector<HTMLElement>('[data-rt-need-file]');
    assert.equal(run0.disabled, c.needsUpload === true, `${c.file}: Run Upstream without a file`);
    if (need) assert.equal(need.hidden, !c.needsUpload);
    if (c.needsUpload) {
      await uploadToBar(bar);
      assert.equal(run0.disabled, false, `${c.file}: Run Upstream after an upload`);
      assert.equal(need!.hidden, true);
    }
    if (c.ownRun) {
      run0.click();
      await tick(30);
      assert.equal(requests.filter((r) => r.path === c.ownRun).at(-1)?.body.engine_mode, 'upstream', `${c.file}: Run Upstream runs the window's problem`);
      assert.equal(requests.some((r) => r.path === c.runPath), false);
      await uploadToBar(bar);
    }
    // Run Upstream posts this toolkit id
    (bar.querySelector('[data-rt-run-upstream]') as HTMLButtonElement).click();
    await tick(30);
    const run = requests.find((r) => r.path === c.runPath);
    assert.ok(run, `${c.file}: Run Upstream must post to ${c.runPath}`);
    assert.equal(run.body.toolkit, c.toolkit);
    // onStatusChanged syncs the modal's own header badge with the bar's engine label
    const label = bar.querySelector('[data-rt-badge]')?.textContent ?? '';
    assert.match(label, /^Upstream \(/, `${c.file}: bar badge after a successful run`);
    const outside = Array.from(root.querySelectorAll('*')).filter((e) => !bar.contains(e) && e.children.length === 0 && (e.textContent ?? '').includes(label));
    assert.ok(outside.length > 0, `${c.file}: header badge must show '${label}' via onStatusChanged`);
    // script, JSON and CSV exports are wired: each is an enabled control, any message is an export outcome, and
    // a missing/throwing getXExport (neither download nor notice) is caught for at least one control per modal
    let observed = 0;
    for (const [sel, ext] of [['[data-rt-export-py]', '.py'], ['[data-rt-export-json]', '.json'], ['[data-rt-export-csv]', '.csv']] as const) {
      const btn = bar.querySelector<HTMLButtonElement>(sel);
      assert.ok(btn && !btn.disabled, `${c.file}: ${sel} must be an enabled control`);
      const before = notes.length;
      const blobsBefore = blobCount();
      btn.click();
      await tick(5);
      const fresh = notes.slice(before);
      if (fresh.length > 0 || blobCount() > blobsBefore) observed++;
      const re = new RegExp(`^Downloaded .*\\${ext}$|ready to export`);
      assert.ok(fresh.every((n) => re.test(n)), `${c.file}: ${sel} raised ${JSON.stringify(fresh)}`);
    }
    assert.ok(observed >= 2, `${c.file}: at least two exports must download or notify (got ${observed})`);
    // hygiene: no dot or bullet separators, no native title tooltips
    assert.equal(/[\u00b7\u2022]/.test(root.textContent ?? ''), false, `${c.file}: no middle-dot or bullet separators`);
    assert.equal(root.querySelectorAll('[title]').length, 0, `${c.file}: no native title= tooltips`);
    // source-level: strings that are not rendered in the default state (errors, empty states) can still hold separators
    const src = readFileSync(resolve(process.cwd(), 'src/components', `${c.file}.ts`), 'utf8');
    assert.equal(/[\u00b7\u2022]/.test(src), false, `${c.file}: no middle-dot or bullet separators in modal source`);
  });
}
