import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  buildCsvContent,
  copyTextToClipboard,
  copyTextWithFeedback,
  downloadCsvFile,
  downloadJsonFile,
  downloadTextFile,
  escapeCsvCell,
  sanitizeExportFilename,
  triggerBlobDownload,
} from '../exportUtils';
import { formatRadialEnsembleCsv } from '../kinematics';
import { rowsToCsv } from '../mcmcSimRealTools';
import {
  buildOfflineVolumeHtml,
  offlineVolumeFilename,
  parseExportCube,
} from '../offlineVolumeHtml';
import { parseContentDispositionFilename } from '../tngSpectraClient';
import { sanitizeDownloadBasename } from '../toolkitRegistry';
import { downloadBlob } from '../../utils/binaryExport';
import { buildCatalogCsv } from '../../components/ExportModal';

interface DownloadHarnessState {
  events: string[];
  downloads: string[];
  scheduled: Array<{ fn: () => void; ms: number }>;
  createdUrls: number;
  revokedUrls: string[];
  anchors: Array<{
    href: string;
    download: string;
    style: { display: string };
    removed: boolean;
  }>;
}

function withDownloadMocks(
  fn: (state: DownloadHarnessState) => void | Promise<void>,
  opts: {
    throwOnClick?: boolean;
    throwOnAppend?: boolean;
    throwOnRevoke?: boolean;
    noBody?: boolean;
    noCreateObjectURL?: boolean;
    noRevokeObjectURL?: boolean;
    noWindowSetTimeout?: boolean;
  } = {},
): void | Promise<void> {
  const g = globalThis as Record<string, unknown>;
  const origDocument = g.document;
  const origWindow = g.window;
  const origSetTimeout = g.setTimeout;
  const origCreate = URL.createObjectURL;
  const origRevoke = URL.revokeObjectURL;

  const state: DownloadHarnessState = {
    events: [],
    downloads: [],
    scheduled: [],
    createdUrls: 0,
    revokedUrls: [],
    anchors: [],
  };

  const restore = () => {
    g.document = origDocument;
    g.window = origWindow;
    g.setTimeout = origSetTimeout;
    URL.createObjectURL = origCreate;
    URL.revokeObjectURL = origRevoke;
  };

  g.document = {
    createElement(tag: string) {
      state.events.push(`create:${tag}`);
      const anchor = {
        href: '',
        download: '',
        style: { display: '' },
        removed: false,
        click() {
          state.events.push(`click:${this.download}`);
          state.downloads.push(this.download);
          if (opts.throwOnClick) {
            throw new Error('click failed');
          }
        },
        remove() {
          this.removed = true;
          state.events.push('remove');
        },
      };
      state.anchors.push(anchor);
      return anchor;
    },
    body: opts.noBody
      ? null
      : {
          appendChild() {
            state.events.push('appendChild');
            if (opts.throwOnAppend) {
              throw new Error('append failed');
            }
          },
        },
  };

  const windowObj: Record<string, unknown> = {};
  const globalScheduleStub = (cb: () => void, ms: number) => {
    state.events.push(`schedule:${ms}`);
    state.scheduled.push({ fn: cb, ms });
    return 1;
  };
  function windowScheduleStub(this: unknown, cb: () => void, ms: number) {
    if (this !== windowObj) {
      throw new TypeError('Illegal invocation');
    }
    return globalScheduleStub(cb, ms);
  }

  if (!opts.noWindowSetTimeout) {
    windowObj.setTimeout = windowScheduleStub;
  }
  g.window = windowObj;
  g.setTimeout = globalScheduleStub;

  if (opts.noCreateObjectURL) {
    (URL as unknown as { createObjectURL?: unknown }).createObjectURL = undefined;
  } else {
    URL.createObjectURL = () => {
      state.createdUrls += 1;
      const url = `blob:audit-${state.createdUrls}`;
      state.events.push(`createObjectURL:${url}`);
      return url;
    };
  }

  if (opts.noRevokeObjectURL) {
    (URL as unknown as { revokeObjectURL?: unknown }).revokeObjectURL = undefined;
  } else {
    URL.revokeObjectURL = (url: string) => {
      state.revokedUrls.push(url);
      state.events.push(`revokeObjectURL:${url}`);
      if (opts.throwOnRevoke) {
        throw new Error('revoke failed');
      }
    };
  }

  try {
    const out = fn(state);
    if (out && typeof (out as Promise<void>).then === 'function') {
      return (out as Promise<void>).finally(restore);
    }
    restore();
    return out;
  } catch (err) {
    restore();
    throw err;
  }
}

function makeRawCube(n = 8): Record<string, unknown> {
  return {
    n,
    half: 400,
    level: 'L0',
    data: new Uint8Array(n * n * n).fill(42),
    stride: 2,
    mask: 400,
    field: 'OVI',
    label: 'O VI',
    units: 'cm^-3',
    vmin: -7,
    vmax: 1,
    lo: -5,
    hi: -1,
    opacity: 0.6,
    volK: 1.6,
    volGain: 1.8,
    cmap: 'tng_dusk',
    lut: new Uint8Array(1024).fill(128),
    camera: { pos: [0, 0, 900], target: [0, 0, 0], up: [0, 1, 0], fov: 40 },
    galaxy: { sim: 'TNG50-1', id: 12, z: 0.5 },
  };
}

describe('render.export UI helpers audit — filename sanitization', () => {
  it('sanitizeExportFilename preserves valid names and normalizes traversal, control chars, Windows-reserved chars/names, and length', () => {
    // Normal names preserved intact
    assert.equal(sanitizeExportFilename('halosight_test.txt'), 'halosight_test.txt');
    assert.equal(sanitizeExportFilename('tng50-1_z0.5.fits'), 'tng50-1_z0.5.fits');
    assert.equal(sanitizeExportFilename('My Export 2026.csv'), 'My Export 2026.csv');
    assert.equal(sanitizeExportFilename('archive.tar.gz'), 'archive.tar.gz');

    // Path traversal & separators
    assert.equal(sanitizeExportFilename('../../etc/passwd'), 'passwd');
    assert.equal(sanitizeExportFilename('..\\..\\windows\\system32\\cmd.exe'), 'cmd.exe');
    assert.equal(sanitizeExportFilename('/abs/path/map.png'), 'map.png');
    assert.equal(sanitizeExportFilename('C:\\dir\\sub\\data.fits'), 'data.fits');
    assert.equal(sanitizeExportFilename('dir/', 'fallback.csv'), 'fallback.csv');
    assert.equal(sanitizeExportFilename('dir\\', 'fallback.csv'), 'fallback.csv');
    assert.equal(sanitizeExportFilename('..', 'fallback.csv'), 'fallback.csv');
    assert.equal(sanitizeExportFilename('...', 'fallback.csv'), 'fallback.csv');
    assert.equal(sanitizeExportFilename('.', 'fallback.csv'), 'fallback.csv');

    // Control characters and Windows-reserved punctuation
    assert.equal(sanitizeExportFilename('foo\x00\r\n\t\x1f\x7fbar.csv'), 'foobar.csv');
    assert.equal(sanitizeExportFilename('bad<file>:name"ok|?.csv'), 'bad_file_name_ok_.csv');
    assert.equal(sanitizeExportFilename('C:relative.fits'), 'C_relative.fits');

    // Leading/trailing dots and trailing spaces
    assert.equal(sanitizeExportFilename('.hidden.csv'), 'hidden.csv');
    assert.equal(sanitizeExportFilename('...foo..bar.csv.. '), 'foo.bar.csv');
    assert.equal(sanitizeExportFilename('report.txt...   '), 'report.txt');

    // Windows-reserved device names (with and without extensions, case-insensitive)
    for (const reserved of ['CON', 'prn', 'Aux', 'NUL', 'COM1', 'com9', 'LPT1', 'lpt9']) {
      assert.equal(sanitizeExportFilename(reserved), `_${reserved}`);
      assert.equal(sanitizeExportFilename(`${reserved}.csv`), `_${reserved}.csv`);
    }
    assert.equal(sanitizeExportFilename('CON.tar.gz'), '_CON.tar.gz');
    assert.equal(sanitizeExportFilename('CON .csv'), '_CON .csv');
    // Non-reserved lookalikes stay untouched
    assert.equal(sanitizeExportFilename('CONSOL.csv'), 'CONSOL.csv');
    assert.equal(sanitizeExportFilename('AUXILIARY.png'), 'AUXILIARY.png');

    // Empty / whitespace / non-string / symbol-only fallback
    assert.equal(sanitizeExportFilename(''), 'download');
    assert.equal(sanitizeExportFilename('   \t\n  ', 'safe.png'), 'safe.png');
    assert.equal(sanitizeExportFilename(null, 'safe.png'), 'safe.png');
    assert.equal(sanitizeExportFilename(undefined, 'safe.png'), 'safe.png');
    assert.equal(sanitizeExportFilename('<>:|?*', 'safe.png'), 'safe.png');

    // Length cap preserves short extension
    const overlong = `${'a'.repeat(260)}.fits`;
    const truncated = sanitizeExportFilename(overlong);
    assert.equal(truncated.length, 200);
    assert.ok(truncated.endsWith('.fits'));
  });

  it('hardens toolkitRegistry.sanitizeDownloadBasename and tngSpectraClient.parseContentDispositionFilename', () => {
    // sanitizeDownloadBasename: Windows reserved names, trailing dots/spaces, extension-preserving cap
    assert.equal(sanitizeDownloadBasename('CON', 'deck.txt'), 'deck.txt');
    assert.equal(sanitizeDownloadBasename('nul.fits', 'deck.txt'), 'deck.txt');
    assert.equal(sanitizeDownloadBasename('COM1.csv', 'deck.txt'), 'deck.txt');
    assert.equal(sanitizeDownloadBasename('lpt9', 'deck.txt'), 'deck.txt');
    assert.equal(sanitizeDownloadBasename('dir/', 'deck.txt'), 'deck.txt');
    assert.equal(sanitizeDownloadBasename('file.txt..  ', 'deck.txt'), 'file.txt');
    const longDeck = `${'x'.repeat(180)}.json`;
    const cappedDeck = sanitizeDownloadBasename(longDeck, 'deck.txt');
    assert.equal(cappedDeck.length, 120);
    assert.ok(cappedDeck.endsWith('.json'));

    // parseContentDispositionFilename: Windows reserved names, trailing dots, extension-preserving cap
    assert.equal(parseContentDispositionFilename('attachment; filename="CON.csv"', 'fallback.csv'), 'fallback.csv');
    assert.equal(parseContentDispositionFilename('attachment; filename="NUL"', 'fallback.csv'), 'fallback.csv');
    assert.equal(parseContentDispositionFilename('attachment; filename="COM5.fits"', 'fallback.csv'), 'fallback.csv');
    assert.equal(parseContentDispositionFilename('attachment; filename="LPT2.txt"', 'fallback.csv'), 'fallback.csv');
    assert.equal(parseContentDispositionFilename('attachment; filename="spec.csv..."', 'fallback.csv'), 'spec.csv');
    const longHeader = `attachment; filename="${'y'.repeat(250)}.csv"`;
    const cappedHeader = parseContentDispositionFilename(longHeader, 'fallback.csv');
    assert.equal(cappedHeader.length, 200);
    assert.ok(cappedHeader.endsWith('.csv'));
  });
});

describe('render.export UI helpers audit — CSV formula-injection & quoting hygiene', () => {
  it('neutralizes spreadsheet formula-injection prefixes while preserving numeric values and RFC-4180 quoting', () => {
    // Formula-triggering strings are neutralized with leading apostrophe
    assert.equal(escapeCsvCell('=1+1'), "'=1+1");
    assert.equal(escapeCsvCell('=SUM(A1,B1)'), `"'=SUM(A1,B1)"`);
    assert.equal(escapeCsvCell('@SUM(A1)'), "'@SUM(A1)");
    assert.equal(escapeCsvCell(`+cmd|'/C calc'!A0`), `'+cmd|'/C calc'!A0`);
    assert.equal(escapeCsvCell('-2+3'), "'-2+3");
    assert.equal(escapeCsvCell('\t=1+1'), "'\t=1+1");
    assert.equal(escapeCsvCell('\r=1+1'), `"'` + `\r=1+1"`);
    assert.equal(escapeCsvCell('\n=1+1'), `"'` + `\n=1+1"`);
    assert.equal(escapeCsvCell('  =HYPERLINK("https://x")'), `"'  =HYPERLINK(""https://x"")"`);

    // Pure numeric strings, bare limit/dash tokens, booleans, and JS numbers stay untouched
    assert.equal(escapeCsvCell(-120.5), '-120.5');
    assert.equal(escapeCsvCell('-42.5'), '-42.5');
    assert.equal(escapeCsvCell('+0.32'), '+0.32');
    assert.equal(escapeCsvCell('-1.5e-4'), '-1.5e-4');
    assert.equal(escapeCsvCell('.25'), '.25');
    assert.equal(escapeCsvCell('-'), '-');
    assert.equal(escapeCsvCell('='), '=');
    assert.equal(escapeCsvCell('@'), '@');
    assert.equal(escapeCsvCell(true), 'true');
    assert.equal(escapeCsvCell(false), 'false');
    assert.equal(escapeCsvCell(Number.NaN), '');
    assert.equal(escapeCsvCell(Number.POSITIVE_INFINITY), '');

    // Shared callers inherit formula hygiene (buildCsvContent, rowsToCsv, buildCatalogCsv, formatRadialEnsembleCsv)
    assert.equal(buildCsvContent(['label', 'val'], [['=EVIL()', -12.3]]), `label,val\n'=EVIL(),-12.3\n`);
    assert.equal(rowsToCsv(['label', 'val'], [['@cmd', '+1.5']]), `label,val\n'@cmd,+1.5\n`);
    assert.ok(buildCatalogCsv([{ sightline_id: '=cmd|calc', b_kpc: 45 }]).csv.includes(`'=cmd|calc,45`));

    const radialCsv = formatRadialEnsembleCsv({
      haloName: '=HYPERLINK("bad")',
      ion: '+O_VI',
      logNThreshold: 13.5,
      totalRays: 1,
      totalDetected: 1,
      overallMedianLogN: 14.0,
      overallP25LogN: 14.0,
      overallP75LogN: 14.0,
      overallCoveringFraction: 1,
      overallFcCi68Lo: 0.5,
      overallFcCi68Hi: 1,
      bins: [
        {
          bMinKpc: 0,
          bMaxKpc: 50,
          nRays: 1,
          nDetected: 1,
          medianLogN: 14.0,
          p25LogN: 14.0,
          p75LogN: 14.0,
          iqrLogN: 0,
          coveringFraction: 1,
          fcCi68Lo: 0.5,
          fcCi68Hi: 1,
        },
      ],
    });
    assert.ok(radialCsv.includes(`"'=HYPERLINK(""bad"")",'+O_VI,`));
  });
});

describe('render.export UI helpers audit — empty guards & URL.revokeObjectURL cleanup', () => {
  it('skips empty/invalid blobs, text, JSON undefined, empty CSV, and missing DOM/URL primitives', () => {
    withDownloadMocks((state) => {
      triggerBlobDownload(new Blob([]), 'empty.csv');
      triggerBlobDownload(null as unknown as Blob, 'null.csv');
      downloadTextFile('', 'empty.txt');
      downloadJsonFile(undefined, 'undef.json');
      downloadCsvFile([], [], 'empty.csv');
      downloadBlob('empty.png', new Blob([]));
      downloadBlob('null.png', null as unknown as Blob);
      assert.equal(state.createdUrls, 0);
      assert.equal(state.downloads.length, 0);
    });

    withDownloadMocks(
      (state) => {
        triggerBlobDownload(new Blob(['ok']), 'file.txt');
        downloadBlob('file.png', new Blob(['png']));
        assert.equal(state.createdUrls, 0);
      },
      { noBody: true },
    );

    withDownloadMocks(
      (state) => {
        triggerBlobDownload(new Blob(['ok']), 'file.txt');
        downloadBlob('file.png', new Blob(['png']));
        assert.equal(state.downloads.length, 0);
      },
      { noCreateObjectURL: true },
    );
  });

  it('sanitizes filenames, removes anchors, and revokes object URLs even when click/append/revoke throw', () => {
    withDownloadMocks(
      (state) => {
        assert.throws(() => triggerBlobDownload(new Blob(['data']), '../../CON\x00.csv', -50), /click failed/);
        assert.equal(state.downloads[0], '_CON.csv');
        assert.equal(state.anchors[0].removed, true);
        assert.equal(state.scheduled.length, 1);
        assert.equal(state.scheduled[0].ms, 1000, 'invalid negative delay must fall back to 1000ms');
        assert.doesNotThrow(() => state.scheduled[0].fn());
        assert.deepEqual(state.revokedUrls, ['blob:audit-1']);

        assert.throws(() => downloadBlob('../../NUL?.png', new Blob(['png'])), /click failed/);
        assert.equal(state.downloads[1], 'NUL_.png');
        assert.equal(state.anchors[1].removed, true);
        assert.equal(state.scheduled[1].ms, 1500);
        assert.doesNotThrow(() => state.scheduled[1].fn());
        assert.deepEqual(state.revokedUrls, ['blob:audit-1', 'blob:audit-2']);

        assert.throws(() => downloadBlob('../../NUL.png', new Blob(['png'])), /click failed/);
        assert.equal(state.downloads[2], '_NUL.png');
        assert.equal(state.anchors[2].removed, true);
        assert.equal(state.scheduled[2].ms, 1500);
        assert.doesNotThrow(() => state.scheduled[2].fn());
        assert.deepEqual(state.revokedUrls, ['blob:audit-1', 'blob:audit-2', 'blob:audit-3']);
      },
      { throwOnClick: true, throwOnRevoke: true },
    );

    withDownloadMocks(
      (state) => {
        assert.throws(() => triggerBlobDownload(new Blob(['data']), 'ok.csv', Number.NaN), /append failed/);
        assert.equal(state.anchors[0].removed, true);
        assert.equal(state.scheduled.length, 1);
        assert.equal(state.scheduled[0].ms, 1000);
        state.scheduled[0].fn();
        assert.deepEqual(state.revokedUrls, ['blob:audit-1']);
      },
      { throwOnAppend: true },
    );

    withDownloadMocks(
      (state) => {
        triggerBlobDownload(new Blob(['data']), 'fallback.txt', Number.POSITIVE_INFINITY);
        assert.equal(state.scheduled.length, 1);
        assert.equal(state.scheduled[0].ms, 1000);
        assert.doesNotThrow(() => state.scheduled[0].fn());
      },
      { noWindowSetTimeout: true, noRevokeObjectURL: true },
    );

    withDownloadMocks((state) => {
      triggerBlobDownload(new Blob(['ok']), 'bound.txt', 250);
      assert.equal(state.downloads[0], 'bound.txt');
      assert.equal(state.anchors[0].removed, true);
      assert.equal(state.scheduled.length, 1);
      assert.equal(state.scheduled[0].ms, 250);
      state.scheduled[0].fn();
      assert.deepEqual(state.revokedUrls, ['blob:audit-1']);
    });
  });

  it('copyTextWithFeedback binds window.setTimeout to window when restoring button label', async () => {
    const g = globalThis as Record<string, unknown>;
    const origNavigator = Object.getOwnPropertyDescriptor(g, 'navigator');
    Object.defineProperty(g, 'navigator', {
      configurable: true,
      writable: true,
      value: {
        clipboard: {
          writeText: async () => undefined,
        },
      },
    });
    try {
      await withDownloadMocks(async (state) => {
        const button = {
          textContent: 'Copy',
          dataset: {} as Record<string, string>,
        } as unknown as HTMLButtonElement;
        const ok = await copyTextWithFeedback('hello', {
          button,
          copiedLabel: 'Copied!',
          durationMs: 400,
        });
        assert.equal(ok, true);
        assert.equal(button.textContent, 'Copied!');
        assert.equal(state.scheduled.length, 1);
        assert.equal(state.scheduled[0].ms, 400);
        state.scheduled[0].fn();
        assert.equal(button.textContent, 'Copy');
      });
    } finally {
      if (origNavigator) {
        Object.defineProperty(g, 'navigator', origNavigator);
      } else {
        delete g.navigator;
      }
    }
  });
});

describe('render.export UI helpers audit — offline HTML export hardening', () => {
  it('sanitizes traversal, control chars, and overlong slugs in offlineVolumeFilename', () => {
    const valid = parseExportCube(makeRawCube());
    assert.ok(typeof valid !== 'string');
    assert.equal(offlineVolumeFilename(valid), 'halosight-3d-tng50-1-12-ovi.html');

    const traversal = parseExportCube({
      ...makeRawCube(),
      galaxy: { sim: '../../etc', id: 'passwd\x00\r\n', z: 0.1 },
      field: 'a<>b..c',
    });
    assert.ok(typeof traversal !== 'string');
    const safeName = offlineVolumeFilename(traversal);
    assert.ok(!safeName.includes('..'));
    // eslint-disable-next-line no-control-regex
    assert.ok(!/[\x00-\x1f<>]/.test(safeName));
    assert.ok(safeName.startsWith('halosight-3d-') && safeName.endsWith('.html'));

    const empty = parseExportCube({
      ...makeRawCube(),
      galaxy: { sim: '   ', id: '', z: null },
      field: '***',
    });
    assert.ok(typeof empty !== 'string');
    assert.equal(offlineVolumeFilename(empty), 'halosight-3d-view.html');

    const overlong = parseExportCube({
      ...makeRawCube(),
      galaxy: { sim: 's'.repeat(180), id: 1, z: null },
      field: 'f'.repeat(40),
    });
    assert.ok(typeof overlong !== 'string');
    const capped = offlineVolumeFilename(overlong);
    assert.ok(capped.endsWith('.html'));
    assert.ok(capped.length <= 'halosight-3d-.html'.length + 120);
  });

  it('rejects invalid cubes and escapes HTML/line-separator characters in buildOfflineVolumeHtml metadata', () => {
    const valid = parseExportCube(makeRawCube());
    assert.ok(typeof valid !== 'string');
    assert.throws(
      () => buildOfflineVolumeHtml({ ...valid, data: new Uint8Array(4) }),
      /invalid export cube/i,
    );
    assert.throws(
      () => buildOfflineVolumeHtml({ ...valid, lut: new Uint8Array(8) }),
      /invalid export cube/i,
    );
    assert.throws(
      () => buildOfflineVolumeHtml({ ...valid, n: 2 }),
      /invalid export cube/i,
    );

    const html = buildOfflineVolumeHtml({
      ...valid,
      label: '</script><img src=x onerror=alert(1)>',
      level: 'L0\u2028\u2029',
    });
    assert.ok(!html.includes('</script><img'));
    assert.ok(html.includes('&lt;/script&gt;&lt;img'));
    const metaMatch = html.match(/<script id="meta" type="application\/json">([^<]*)<\/script>/);
    assert.ok(metaMatch);
    assert.ok(!metaMatch[1].includes('<') && !metaMatch[1].includes('>'));
    assert.ok(!metaMatch[1].includes('\u2028') && !metaMatch[1].includes('\u2029'));
  });

  it('hardens sanitizeExportFilename against C1/bidi chars and unsafe fallbacks, and guards JSON/CSV/Blob edge cases', () => {
    // Unsafe fallback and bidi/C1 control characters
    assert.equal(sanitizeExportFilename('report\u202egnp\u0085.csv'), 'reportgnp.csv');
    assert.equal(sanitizeExportFilename('', '../../CON\x00.csv'), '_CON.csv');
    assert.equal(sanitizeExportFilename(null, '///'), 'download');

    // Empty/non-array/corrupt CSV inputs
    assert.equal(buildCsvContent([], []), '');
    assert.equal(buildCsvContent([], [[1, 2]]), '1,2\n');
    assert.equal(
      buildCsvContent(['a', 'b'], [null as unknown as string[], [1, Object.create(null)], [2, Symbol('x') as unknown as string]]),
      'a,b\n1,\n2,\n',
    );

    // JSON/CSV/Blob NaN, Infinity, null, circular, BigInt, negative blob size, and throwing setTimeout
    withDownloadMocks((state) => {
      const circular: Record<string, unknown> = {};
      circular.self = circular;
      downloadJsonFile(null, 'null.json');
      downloadJsonFile(Number.NaN, 'nan.json');
      downloadJsonFile(Number.POSITIVE_INFINITY, 'inf.json');
      downloadJsonFile(circular, 'circular.json');
      downloadJsonFile({ n: 1n }, 'bigint.json');
      downloadCsvFile([], [null as unknown as string[]], 'corrupt.csv');
      triggerBlobDownload({ size: -5 } as unknown as Blob, 'neg.bin');
      triggerBlobDownload({ size: Number.NaN } as unknown as Blob, 'nan.bin');
      assert.equal(state.createdUrls, 0);
      assert.equal(state.downloads.length, 0);
    });

    // If timer scheduling throws, URL.revokeObjectURL must still execute synchronously without leaking
    const g = globalThis as Record<string, unknown>;
    withDownloadMocks((state) => {
      const origWin = g.window;
      g.window = {
        setTimeout() {
          throw new Error('timer broken');
        },
      };
      try {
        triggerBlobDownload(new Blob(['ok']), 'safe.txt');
        assert.deepEqual(state.revokedUrls, ['blob:audit-1']);
      } finally {
        g.window = origWin;
      }
    });

    // parseExportCube & buildOfflineVolumeHtml reject prototype-inherited fields, NaN/Inf metadata, and empty/corrupt cubes
    const protoCube = Object.create(makeRawCube());
    assert.equal(parseExportCube(protoCube), 'Cube size is out of range');
    assert.equal(parseExportCube([]), 'The 3D view did not answer');
    assert.equal(parseExportCube({ ...makeRawCube(), half: 1e308 }), 'Cube metadata is incomplete');
    assert.equal(parseExportCube({ ...makeRawCube(), volK: 1e200, opacity: 1e200 }), 'Cube metadata is incomplete');
    assert.equal(parseExportCube({ ...makeRawCube(), lo: Number.MAX_VALUE, hi: Number.MAX_VALUE }), 'Cube metadata is incomplete');
    assert.equal(
      parseExportCube({ ...makeRawCube(), camera: { pos: [0, 0, 1], target: [0, 0, 0], up: [1.5e308, 1.5e308, 0], fov: 40 } }),
      'Camera is missing',
    );
    const nanIdCube = parseExportCube({ ...makeRawCube(), galaxy: { sim: 'TNG', id: Number.NaN, z: Number.POSITIVE_INFINITY } });
    assert.ok(typeof nanIdCube !== 'string');
    assert.equal(nanIdCube.galaxy.id, '');
    assert.equal(nanIdCube.galaxy.z, null);

    const valid = parseExportCube(makeRawCube());
    assert.ok(typeof valid !== 'string');
    for (const badCube of [
      { ...valid, half: Number.NaN },
      { ...valid, half: 0 },
      { ...valid, lo: Number.NaN },
      { ...valid, lo: 2, hi: 2 },
      { ...valid, vmin: Number.POSITIVE_INFINITY },
      { ...valid, stride: 0 },
      { ...valid, mask: -1 },
      { ...valid, opacity: Number.NaN },
      { ...valid, volK: -1 },
      { ...valid, camera: { pos: [0, 0, 1], target: [0, 0, 0], up: [0, 0, 0], fov: 40 } },
      { ...valid, data: new Uint8Array(0) },
    ]) {
      assert.throws(() => buildOfflineVolumeHtml(badCube), /invalid export cube/i);
    }

    // XSS in title, units, cmap, galaxy.sim, galaxy.id, and NaN galaxy.z in direct buildOfflineVolumeHtml call
    const scriptOpen = String.fromCharCode(60) + 'script>';
    const scriptClose = String.fromCharCode(60) + '/script>';
    const xssHtml = buildOfflineVolumeHtml({
      ...valid,
      label: '" onclick="alert(1)',
      units: `cm^-3${scriptOpen}alert(2)${scriptClose}`,
      cmap: '<img src=x onerror=alert(3)>',
      galaxy: { sim: '<svg/onload=alert(4)>', id: Number.NaN, z: Number.NaN },
    });
    assert.ok(!xssHtml.includes(`${scriptOpen}alert(2)`));
    assert.ok(!xssHtml.includes('<img src=x'));
    assert.ok(!xssHtml.includes('<svg/onload='));
    assert.ok(!xssHtml.includes('aria-label="" onclick='));
    assert.ok(!xssHtml.includes('z = NaN'));
    assert.ok(xssHtml.includes('cm<sup>-3</sup>&lt;script&gt;'));

    // Null-prototype and throwing toString() objects in string fields do not throw TypeError
    const nullProto = Object.create(null) as string;
    const throwingObj = {
      toString() {
        throw new Error('bad toString');
      },
    } as unknown as string;
    const parsedWeird = parseExportCube({
      ...makeRawCube(),
      label: nullProto,
      units: throwingObj,
      galaxy: { sim: nullProto, id: throwingObj, z: 0.25 },
    });
    assert.ok(typeof parsedWeird !== 'string');
    assert.equal(parsedWeird.label, 'OVI');
    assert.equal(parsedWeird.units, '');
    assert.equal(parsedWeird.galaxy.sim, '');
    assert.equal(parsedWeird.galaxy.id, '');
    assert.doesNotThrow(() =>
      buildOfflineVolumeHtml({
        ...valid,
        label: nullProto,
        units: throwingObj,
        cmap: nullProto,
        level: throwingObj,
        field: nullProto,
        galaxy: { sim: throwingObj, id: nullProto, z: 0.5 },
      }),
    );
    assert.equal(
      offlineVolumeFilename({
        ...valid,
        field: nullProto,
        galaxy: { sim: throwingObj, id: nullProto, z: 0.5 },
      }),
      'halosight-3d-view.html',
    );
  });

  it('copyTextToClipboard cleans up textarea via removeChild fallback even when execCommand throws', async () => {
    const g = globalThis as Record<string, unknown>;
    const origDoc = Object.getOwnPropertyDescriptor(g, 'document');
    const origNav = Object.getOwnPropertyDescriptor(g, 'navigator');
    let removedByParent = false;
    const fakeTa = {
      value: '',
      style: {} as Record<string, string>,
      parentNode: null as unknown,
      setAttribute() {},
      focus() {},
      select() {},
    };
    const body = {
      appendChild(el: typeof fakeTa) {
        el.parentNode = body;
      },
      removeChild(el: typeof fakeTa) {
        if (el === fakeTa) {
          removedByParent = true;
          el.parentNode = null;
        }
      },
    };
    Object.defineProperty(g, 'navigator', {
      configurable: true,
      writable: true,
      value: {},
    });
    Object.defineProperty(g, 'document', {
      configurable: true,
      writable: true,
      value: {
        body,
        createElement: () => fakeTa,
        execCommand() {
          throw new Error('execCommand blocked');
        },
      },
    });
    try {
      const ok = await copyTextToClipboard('test-payload');
      assert.equal(ok, false);
      assert.equal(removedByParent, true);
    } finally {
      if (origDoc) {
        Object.defineProperty(g, 'document', origDoc);
      } else {
        delete g.document;
      }
      if (origNav) {
        Object.defineProperty(g, 'navigator', origNav);
      } else {
        delete g.navigator;
      }
    }
  });
});
