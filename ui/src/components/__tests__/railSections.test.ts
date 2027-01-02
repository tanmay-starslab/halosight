import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { Window } from 'happy-dom';
import { CATALOG_OBJECTS } from '../../data/catalog';
import { pushRecent, RAIL_RECENT_KEY, RAIL_SECTIONS_KEY, RECENT_MAX } from '../../state/railSections';
import { dispatchSpectraCast } from '../explorerHudModel';
import { store } from '../../state/store';
import { RailSections } from '../RailSections';

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
const prevFetch = globalThis.fetch;
let win: Window;
let calls: Array<{ url: string; method: string }>;
let routes: Record<string, unknown>;

beforeEach(() => {
  win = new Window();
  Object.assign(globalThis, { window: win, document: win.document, localStorage: win.localStorage, CustomEvent: win.CustomEvent });
  calls = [];
  routes = {};
  globalThis.fetch = (async (u: string, init?: RequestInit) => {
    const path = new URL(String(u), 'http://x').pathname;
    calls.push({ url: path, method: init?.method ?? 'GET' });
    return path in routes ? json(routes[path]) : json({}, 404);
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = prevFetch;
});

const settle = () => new Promise((r) => setTimeout(r, 20));
function mount(): { rs: RailSections; host: HTMLElement } {
  const host = win.document.createElement('div') as unknown as HTMLElement;
  win.document.body.appendChild(host as never);
  return { rs: new RailSections(host), host };
}
const body = (host: HTMLElement, id: string) => host.querySelector(`#rail-sec-b-${id}`) as HTMLElement;
const [objA, objB] = [CATALOG_OBJECTS[0], CATALOG_OBJECTS[1]];

describe('RailSections', () => {
  test('pushRecent puts newest first, dedupes and caps', () => {
    let l = [] as ReturnType<typeof pushRecent>;
    for (let i = 0; i < RECENT_MAX + 4; i++) l = pushRecent(l, { id: `o${i}`, name: 'n', suite: 's', scale: 'cgm' });
    assert.equal(l.length, RECENT_MAX);
    assert.equal(l[0].id, `o${RECENT_MAX + 3}`);
    l = pushRecent(l, { id: 'o5', name: 'n', suite: 's', scale: 'cgm' });
    assert.equal(l[0].id, 'o5');
    assert.equal(l.filter((e) => e.id === 'o5').length, 1);
  });

  test('empty state is honest and the session rows are present', async () => {
    const { host } = mount();
    await settle();
    assert.match(body(host, 'activity').textContent ?? '', /Server not reached|Nothing running/);
    const session = body(host, 'session').textContent ?? '';
    for (const k of ['Object', 'Source', '3D tier', 'Server']) assert.ok(session.includes(k), k);
    assert.ok(!new RegExp(`[|${String.fromCharCode(0xb7, 0x2022)}]`).test(host.textContent ?? ''), 'no dot or pipe separators');
  });

  test('a ray cast on a hosted object is not called a catalog spectrum', async () => {
    store.selectObject(objA);
    store.patch({ engineMode: 'hf-cloud' });
    const { rs, host } = mount();
    const source = () => body(host, 'session').textContent ?? '';
    assert.match(source(), /Hosted catalog spectra/);
    const cast = { source: 'rust-local' as const, spectra: [], losProfile: null, hostedImpactKpc: null, error: null };
    dispatchSpectraCast({ ...cast, objectId: objB.id });
    assert.match(source(), /Hosted catalog spectra/, 'another object');
    dispatchSpectraCast({ ...cast, objectId: objA.id });
    assert.match(source(), /Local server spectra/);
    rs.destroy();
  });

  test('recent lists opened objects and a click reopens one', async () => {
    store.selectObject(objA);
    const { host } = mount();
    store.selectObject(objB);
    const rows = host.querySelectorAll('.rail-recent');
    assert.ok(rows.length >= 2);
    assert.equal((rows[0] as HTMLElement).dataset.recent, objB.id);
    assert.ok(JSON.parse(localStorage.getItem(RAIL_RECENT_KEY) ?? '[]').length >= 2);
    (host.querySelector(`[data-recent="${objA.id}"]`) as HTMLElement).click();
    await settle();
    assert.equal(store.get().activeObject.id, objA.id);
  });

  test('a recent row shows the short suite label, so a long suite key cannot push the name out', () => {
    localStorage.setItem(RAIL_RECENT_KEY, JSON.stringify([{ id: 'ism-x', name: '60 pc SN Blast', suite: 'TheWell-supernova_explosion_64', scale: 'ISM' }]));
    const { host } = mount();
    const row = host.querySelector('[data-recent="ism-x"]') as HTMLElement;
    assert.equal(row.querySelector('.rail-row-main')?.textContent, '60 pc SN Blast');
    assert.equal(row.querySelector('.rail-row-sub')?.textContent, 'The Well SN ISM');
    assert.equal(row.dataset.tooltip, '60 pc SN Blast, TheWell-supernova_explosion_64, ISM');
  });

  test('activity shows real progress and cancels an agent task', async () => {
    routes['/api/tng/spectra/archive/status'] = [{ job_id: 'j1', filename: 'cells.h5', status: 'downloading', bytes_downloaded: 40, total_bytes: 100 }];
    routes['/api/ai/tasks'] = [{ id: 't1', title: 'Survey run', status: 'running', progress: 55 }];
    const { host } = mount();
    await settle();
    const text = body(host, 'activity').textContent ?? '';
    assert.ok(text.includes('cells.h5') && text.includes('40%'));
    assert.ok(text.includes('Survey run') && text.includes('55%'));
    assert.equal(host.querySelector('[data-sec="activity"] [data-count]')!.textContent, '2');
    (host.querySelector('[data-cancel="t1"]') as HTMLElement).click();
    await settle();
    assert.ok(calls.some((c) => c.url === '/api/ai/tasks/t1/cancel' && c.method === 'POST'));
    assert.equal(host.querySelectorAll('[data-cancel]').length, 1, 'downloads have no cancel endpoint, so no button');
  });

  test('collapse persists across mounts', () => {
    const a = mount();
    const head = a.host.querySelector('#rail-sec-h-recent') as HTMLElement;
    assert.equal(head.getAttribute('aria-expanded'), 'true');
    head.click();
    assert.equal(head.getAttribute('aria-expanded'), 'false');
    assert.equal(body(a.host, 'recent').hidden, true);
    assert.equal(JSON.parse(localStorage.getItem(RAIL_SECTIONS_KEY)!).recent, false);
    a.rs.destroy();
    const b = mount();
    assert.equal((b.host.querySelector('#rail-sec-h-recent') as HTMLElement).getAttribute('aria-expanded'), 'false');
    assert.equal((b.host.querySelector('#rail-sec-h-activity') as HTMLElement).getAttribute('aria-expanded'), 'true');
  });

  test('arrow keys walk headers and rows', () => {
    store.selectObject(objA);
    const { host } = mount();
    const head = host.querySelector('#rail-sec-h-recent') as HTMLElement;
    head.focus();
    head.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }) as unknown as Event);
    assert.ok((document.activeElement as HTMLElement).classList.contains('rail-recent'));
    (document.activeElement as HTMLElement).dispatchEvent(new win.KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }) as unknown as Event);
    assert.equal(document.activeElement, head);
  });
});

