import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  checkOption,
  defaultOptions,
  engineBadgeText,
  fetchLabsList,
  formatCell,
  getCachedLabsList,
  isOptionVisible,
  newSessionId,
  resetLabsListCacheForTests,
  subscribeLabsList,
  type LabManifest,
  type LabOptionSpec,
  type LabsListPayload,
} from '../labClient';
import { invalidateStatusCaches } from '../../api/client';

const readUi = (rel: string): string => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

const opt = (o: Partial<LabOptionSpec>): LabOptionSpec => ({ id: 'x', type: 'float', label: 'X', default: 0, ...o });

describe('lab framework client helpers', () => {
  it('fills defaults from the manifest', () => {
    const m = {
      options: [opt({ id: 'a', default: 1.5 }), opt({ id: 'b', type: 'bool', default: true })],
    } as unknown as LabManifest;
    assert.deepEqual(defaultOptions(m), { a: 1.5, b: true });
  });

  it('applies when conditions and the beginner/advanced split', () => {
    const law = opt({ id: 'law', type: 'enum', choices: ['CCM89'], default: 'CCM89', when: 'corrected == false' });
    assert.equal(isOptionVisible(law, { corrected: false }, false), true);
    assert.equal(isOptionVisible(law, { corrected: true }, false), false);
    const adv = opt({ id: 'seed', type: 'int', advanced: true });
    assert.equal(isOptionVisible(adv, {}, false), false);
    assert.equal(isOptionVisible(adv, {}, true), true);
  });

  it('checks values the same way the server does', () => {
    assert.equal(checkOption(opt({ min: 2, max: 4 }), 3), null);
    assert.notEqual(checkOption(opt({ min: 2, max: 4 }), 5), null);
    assert.notEqual(checkOption(opt({}), Number.NaN), null);
    assert.notEqual(checkOption(opt({ type: 'int' }), 1.5), null);
    assert.equal(checkOption(opt({ type: 'enum', choices: ['a'] }), 'a'), null);
    assert.notEqual(checkOption(opt({ type: 'enum', choices: ['a'] }), 'a; rm'), null);
    assert.notEqual(checkOption(opt({ type: 'bool' }), 'true'), null);
  });

  it('names what actually ran, and never claims upstream without an engine record or install', () => {
    assert.equal(engineBadgeText([{ step: 's', package: 'PyNeb', version: '1.1.32' }], null, 'PyNeb'), 'PyNeb 1.1.32');
    assert.equal(
      engineBadgeText(
        [
          { step: 'read', package: 'PyNeb', version: '1.1.32' },
          { step: 'fit', package: 'Built-in (HaloSight)', version: '0.8.2' },
        ],
        null,
        'PyNeb',
      ),
      'Mixed',
    );
    assert.equal(engineBadgeText([], { available: false, version: null, python: 'python3' }, 'PyNeb'), 'PyNeb not installed');
    assert.equal(engineBadgeText([], { available: true, version: '1.1.32', python: 'python3' }, 'PyNeb'), 'PyNeb 1.1.32');
  });

  it('formats table cells without inventing values', () => {
    assert.equal(formatCell(null), '');
    assert.equal(formatCell(Number.NaN), '');
    assert.equal(formatCell(9998.489541225548), '9998.5');
    assert.equal(formatCell(1.0001364106899716e-5), '1.000e-5');
    assert.equal(formatCell('DEMO_A'), 'DEMO_A');
  });

  it('makes session ids the server accepts', () => {
    const id = newSessionId();
    assert.match(id, /^[a-z0-9_-]{8,64}$/);
  });

  it('discards stale /api/labs responses from invalidated generations without overwriting newer cache state', async () => {
    resetLabsListCacheForTests();
    const seen: (LabsListPayload | null)[] = [];
    const unsub = subscribeLabsList((p) => seen.push(p));

    let resolveFirst!: (resp: Response) => void;
    let resolveSecond!: (resp: Response) => void;
    let callIdx = 0;

    const fetcher = (async () => {
      callIdx += 1;
      if (callIdx === 1) {
        return new Promise<Response>((res) => {
          resolveFirst = res;
        });
      }
      return new Promise<Response>((res) => {
        resolveSecond = res;
      });
    }) as unknown as typeof fetch;

    try {
      const p1 = fetchLabsList({ fetcher, apiBase: '' });
      invalidateStatusCaches('/api/envs');
      const p2 = fetchLabsList({ fetcher, apiBase: '' });

      const freshPayload: LabsListPayload = {
        labs: [
          {
            id: 'enzo-grackle',
            name: 'Enzo + Grackle',
            summary: 'Cooling solver',
            engine: {
              available: true,
              version: '1.2',
              python: 'python3.12',
              env_group: 'cgm',
              env: 'cgm',
              preflight: {
                toolkit: 'enzo-grackle',
                package: 'gracklepy',
                pinned_version: '1.2',
                python_abi: 'cp312',
                wheel_platforms: ['linux-x86_64'],
                no_wheel_platforms: ['windows'],
                caveat: 'cp312 wheel only on linux-x86_64/macOS',
              },
            },
          },
        ],
        preflight_caveats: [
          {
            toolkit: 'enzo-grackle',
            package: 'gracklepy',
            pinned_version: '1.2',
            python_abi: 'cp312',
            wheel_platforms: ['linux-x86_64'],
            no_wheel_platforms: ['windows'],
            caveat: 'cp312 wheel only on linux-x86_64/macOS',
          },
        ],
      };

      resolveSecond({
        ok: true,
        status: 200,
        json: async () => freshPayload,
      } as unknown as Response);
      await p2;
      assert.equal(getCachedLabsList()?.labs[0].engine.available, true);

      resolveFirst({
        ok: true,
        status: 200,
        json: async () => ({
          labs: [
            {
              id: 'enzo-grackle',
              name: 'Enzo + Grackle',
              summary: 'Cooling solver',
              engine: { available: false, version: null, python: 'python3.12' },
            },
          ],
        }),
      } as unknown as Response);
      await p1;

      assert.equal(getCachedLabsList()?.labs[0].engine.available, true, 'stale response must not overwrite newer cache');
      assert.equal(seen.length, 1, 'stale response must not notify subscribers');
    } finally {
      unsub();
      resetLabsListCacheForTests();
    }
  });
});

describe('LabView placement and safety', () => {
  const src = readUi('components/LabView.ts');
  const modal = readUi('components/PynebToolkitModal.ts');

  it('mounts inside the existing PyNeb window, not a new modal', () => {
    assert.match(modal, /new LabView\('pyneb'/);
    assert.match(modal, /data-pyneb-tab="lab"/);
    assert.equal(/role', 'dialog'|aria-modal/.test(src), false, 'LabView must not create its own dialog');
  });

  it('escapes user-controlled text and uses the single tooltip system', () => {
    assert.match(src, /escapeHtml\(formatCell\(v\)\)/);
    assert.equal(/\stitle="/.test(src), false, 'raw title= attributes are not allowed');
    assert.equal(src.includes('\u00b7') || src.includes('\u2022'), false);
  });

  it('keeps the built-in kernel reachable', () => {
    assert.match(src, /Built-in \(HaloSight\)/);
    assert.match(modal, /onOpenBuiltin/);
  });

  it('offers the built-in kernel when the lab cannot load (no toolkits/ folder)', () => {
    const errBranch = src.slice(src.indexOf('if (!m) {'), src.indexOf('const steps ='));
    assert.match(errBranch, /Lab unavailable: \$\{escapeHtml\(this\.loadError\)\}\$\{builtin\}/);
    assert.match(errBranch, /data-lab-builtin/);
    assert.match(errBranch, /addEventListener\('click', \(\) => this\.opts\.onOpenBuiltin/);
  });

  it('keeps the file picker keyboard reachable and error text readable in light theme', () => {
    const src = readUi('components/LabView.ts');
    assert.doesNotMatch(src, /<label class="lab-btn">Open file<input/);
    assert.match(src, /<button type="button" class="lab-btn" data-lab-pick>Open file<\/button><input type="file"/);
    assert.match(src, /\[data-theme='light'\] \.lab-error, \[data-theme='light'\] \.lab-field \.lab-err \{ color: #b91c1c; \}/);
  });
});
