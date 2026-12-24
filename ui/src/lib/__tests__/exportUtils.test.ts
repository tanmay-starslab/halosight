import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  buildCsvContent,
  copyTextToClipboard,
  copyTextWithFeedback,
  downloadBibtexFile,
  downloadCsvFile,
  downloadJsonFile,
  downloadPythonFile,
  escapeCsvCell,
  escapeLatex,
  escapePythonString,
  escapeShellSingleQuoted,
  sanitizePythonDocstring,
  triggerBlobDownload,
} from '../exportUtils';
import {
  copyTextToClipboard as kinematicsCopyTextToClipboard,
  escapeLatex as kinematicsEscapeLatex,
} from '../kinematics';
import { buildReproducibleScriptsForContext } from '../../components/ExportModal';
import { tableToCsv } from '../../components/ArchiveCollectorModal';

describe('exportUtils — LaTeX escaping', () => {
  it('escapes all 10 LaTeX special characters in a single pass without double-escaping braces', () => {
    const raw = '\\#$%&_{}^~';
    const out = escapeLatex(raw);
    assert.equal(
      out,
      '\\textbackslash{}\\#\\$\\%\\&\\_\\{\\}\\textasciicircum{}\\textasciitilde{}',
    );
    assert.equal(out.includes('\\textbackslash\\{\\}'), false);
    assert.equal(kinematicsEscapeLatex(raw), out);
  });

  it('handles astrophysics axis titles and captions with ^, ~, _, and braces', () => {
    const caption = 'Column density 10^14 cm^-2 at ~200 kpc for M_sun yr^-1 {O VI}';
    const out = escapeLatex(caption);
    assert.equal(
      out,
      'Column density 10\\textasciicircum{}14 cm\\textasciicircum{}-2 at \\textasciitilde{}200 kpc for M\\_sun yr\\textasciicircum{}-1 \\{O VI\\}',
    );
  });
});

describe('exportUtils — RFC-4180 CSV escaping', () => {
  it('quotes values containing comma, quote, LF, or CR and handles null/non-finite', () => {
    assert.equal(escapeCsvCell('plain'), 'plain');
    assert.equal(escapeCsvCell('a,b'), '"a,b"');
    assert.equal(escapeCsvCell('say "hi"'), '"say ""hi"""');
    assert.equal(escapeCsvCell('line1\nline2'), '"line1\nline2"');
    assert.equal(escapeCsvCell('line1\rline2'), '"line1\rline2"');
    assert.equal(escapeCsvCell('line1\r\nline2'), '"line1\r\nline2"');
    assert.equal(escapeCsvCell(null), '');
    assert.equal(escapeCsvCell(undefined), '');
    assert.equal(escapeCsvCell(Number.NaN), '');
    assert.equal(escapeCsvCell(Number.POSITIVE_INFINITY), '');
    assert.equal(escapeCsvCell(42.5), '42.5');
  });

  it('escapes both CSV headers and CR-containing cells in ArchiveCollectorModal.tableToCsv', () => {
    const csv = tableToCsv({
      query_id: 'q1',
      provider_id: 'simbad',
      provider_name: 'SIMBAD',
      preset_id: null,
      title: 'Test',
      adql: 'SELECT *',
      source_mode: 'live',
      cache_hit: false,
      cache_key: 'k1',
      columns: [
        { name: 'col,with,comma', dtype: 'char', unit: '' },
        { name: 'quote"col', dtype: 'char', unit: '' },
      ],
      rows: [
        {
          'col,with,comma': 'has\rcarriage',
          'quote"col': 'a,"b"\nc',
        },
      ],
      row_count: 1,
      citation: '',
      bibcode: '',
      bibtex: '',
      elapsed_ms: 1,
    });
    assert.equal(
      csv,
      '"col,with,comma","quote""col"\n"has\rcarriage","a,""b""\nc"\n',
    );
  });
});

describe('exportUtils — Python & shell script escaping', () => {
  it('escapes adversarial quotes, backslashes, newlines, and shell metacharacters', () => {
    assert.equal(escapePythonString('a"b\\c\nd'), '"a\\"b\\\\c\\nd"');
    assert.equal(
      sanitizePythonDocstring('hello """world"""\nnext"'),
      'hello \\"\\"\\"world\\"\\"\\" next\\"',
    );
    assert.equal(
      sanitizePythonDocstring('trailing """'),
      'trailing \\"\\"\\"',
    );
    assert.equal(
      escapeShellSingleQuoted("foo'bar'baz"),
      "foo'\\''bar'\\''baz",
    );

    const { python, cli } = buildReproducibleScriptsForContext(
      {
        scale: 'cgm"\nimport os',
        objectId: 'halo\'"; $(whoami) `id`\n',
        galaxyLabel: 'MW """injected"""\nprint(1)',
        suite: 'TNG\\50 "test"',
        bKpc: 45,
        rVirKpc: 210,
        redshift: 0.2,
        azimuthDeg: 30,
        rUV: 20000,
        snr: 30,
        model: 'c17-fg11',
        estimator: 'nearest_cell',
        activeTab: 'radial',
        rayEnds: { p0: [0, 45, -250], p1: [0, 45, 250] },
        hostedBaseUrl: '',
      },
      'http://127.0.0.1:8790/path?q=\'$(id)"',
    );

    // Python docstring must remain a single line without unescaped triple quotes
    const docLine = python.split('\n')[1];
    assert.ok(docLine.startsWith('"""Reproducible HaloSight script'));
    assert.ok(docLine.endsWith('"""'));
    assert.equal(docLine.slice(3, -3).includes('"""'), false);

    // String literals must be JSON-escaped single-line Python literals
    assert.ok(python.includes('object_id="halo\'\\"; $(whoami) `id`\\n",'));
    assert.ok(python.includes('scale="cgm\\"\\nimport os",'));
    assert.ok(python.includes('suite="TNG\\\\50 \\"test\\"",'));
    assert.ok(python.includes('with CgsClient("http://127.0.0.1:8790/path?q=\'$(id)\\"") as cgs:'));

    // The scripts name the selected model: the server's default may be another one
    assert.ok(python.includes('model="c17-fg11",'));
    assert.ok(python.includes('estimator="nearest_cell",'));
    assert.ok(cli.includes('"estimator":"nearest_cell"'));
    assert.ok(cli.includes('"model":"c17-fg11"'));

    // Shell command must single-quote both URL and payload with '\'' escaping
    assert.ok(cli.includes("-X POST 'http://127.0.0.1:8790/path?q='\\''$(id)\"/api/hosted/raycast'"));
    assert.ok(cli.includes("-d '"));
    // No unescaped single quote breakout inside payload
    const dIdx = cli.indexOf("-d '");
    const pipeIdx = cli.indexOf("' | python3");
    assert.ok(dIdx > 0 && pipeIdx > dIdx);
    const payloadSegment = cli.slice(dIdx + 4, pipeIdx);
    const withoutEscapedSingleQuotes = payloadSegment.replace(/'\\''/g, '');
    assert.equal(withoutEscapedSingleQuotes.includes("'"), false);
  });
});

describe('exportUtils — deferred Blob download lifecycle', () => {
  it('appends anchor to document.body before click and defers URL.revokeObjectURL', () => {
    const events: string[] = [];
    const scheduled: Array<{ fn: () => void; ms: number }> = [];

    const origDocument = (globalThis as Record<string, unknown>).document;
    const origWindow = (globalThis as Record<string, unknown>).window;
    const origCreateObjectURL = URL.createObjectURL;
    const origRevokeObjectURL = URL.revokeObjectURL;

    try {
      const fakeAnchor = {
        href: '',
        download: '',
        style: { display: '' },
        click() {
          events.push(`click:${this.download}`);
        },
        remove() {
          events.push('remove');
        },
      };
      (globalThis as Record<string, unknown>).document = {
        createElement(tag: string) {
          events.push(`create:${tag}`);
          return fakeAnchor;
        },
        body: {
          appendChild() {
            events.push('appendChild');
          },
        },
      };
      (globalThis as Record<string, unknown>).window = {
        setTimeout(fn: () => void, ms: number) {
          scheduled.push({ fn, ms });
          return 1;
        },
      };
      URL.createObjectURL = () => {
        events.push('createObjectURL');
        return 'blob:test-url';
      };
      URL.revokeObjectURL = (url: string) => {
        events.push(`revokeObjectURL:${url}`);
      };

      triggerBlobDownload(new Blob(['hello'], { type: 'text/plain' }), 'halosight_test.txt', 1000);

      assert.deepEqual(events, [
        'createObjectURL',
        'create:a',
        'appendChild',
        'click:halosight_test.txt',
        'remove',
      ]);
      assert.equal(scheduled.length, 1);
      assert.equal(scheduled[0].ms, 1000);

      // Revocation fires only when deferred timer executes
      scheduled[0].fn();
      assert.equal(events[events.length - 1], 'revokeObjectURL:blob:test-url');
    } finally {
      (globalThis as Record<string, unknown>).document = origDocument;
      (globalThis as Record<string, unknown>).window = origWindow;
      URL.createObjectURL = origCreateObjectURL;
      URL.revokeObjectURL = origRevokeObjectURL;
    }
  });

  it('builds RFC-4180 CSV content and dispatches typed JSON/CSV/Python/BibTeX downloads', async () => {
    assert.equal(
      buildCsvContent(
        ['id', 'label,with,comma', 'note'],
        [
          [1, 'halo "A"', null],
          [2, 'line1\nline2', Number.NaN],
        ],
      ),
      'id,"label,with,comma",note\n1,"halo ""A""",\n2,"line1\nline2",\n',
    );

    const captured: Array<{ filename: string; mime: string; text: string }> = [];
    const origDocument = (globalThis as Record<string, unknown>).document;
    const origWindow = (globalThis as Record<string, unknown>).window;
    const origCreateObjectURL = URL.createObjectURL;
    const origRevokeObjectURL = URL.revokeObjectURL;

    try {
      let lastBlob: Blob | null = null;
      const fakeAnchor = {
        href: '',
        download: '',
        style: { display: '' },
        click() {
          if (lastBlob) {
            captured.push({ filename: this.download, mime: lastBlob.type, text: '' });
          }
        },
        remove() {},
      };
      (globalThis as Record<string, unknown>).document = {
        createElement: () => fakeAnchor,
        body: { appendChild: () => {} },
      };
      (globalThis as Record<string, unknown>).window = {
        setTimeout: () => 1,
      };
      URL.createObjectURL = (blob: Blob | MediaSource) => {
        lastBlob = blob as Blob;
        return 'blob:typed';
      };
      URL.revokeObjectURL = () => {};

      downloadJsonFile({ ok: true, n: 3 }, 'out.json');
      captured[captured.length - 1].text = await (lastBlob as unknown as Blob).text();

      downloadCsvFile(['a', 'b'], [[1, 'x,y']], 'out.csv');
      captured[captured.length - 1].text = await (lastBlob as unknown as Blob).text();

      downloadPythonFile('print("hi")\n', 'run.py');
      captured[captured.length - 1].text = await (lastBlob as unknown as Blob).text();

      downloadBibtexFile('@article{k, title={T}}', 'cite.bib');
      captured[captured.length - 1].text = await (lastBlob as unknown as Blob).text();

      assert.equal(captured.length, 4);
      assert.equal(captured[0].filename, 'out.json');
      assert.ok(captured[0].mime.startsWith('application/json'));
      assert.equal(JSON.parse(captured[0].text).n, 3);

      assert.equal(captured[1].filename, 'out.csv');
      assert.ok(captured[1].mime.startsWith('text/csv'));
      assert.equal(captured[1].text, 'a,b\n1,"x,y"\n');

      assert.equal(captured[2].filename, 'run.py');
      assert.ok(captured[2].mime.startsWith('text/x-python'));
      assert.equal(captured[2].text, 'print("hi")\n');

      assert.equal(captured[3].filename, 'cite.bib');
      assert.ok(captured[3].mime.startsWith('application/x-bibtex'));
      assert.equal(captured[3].text, '@article{k, title={T}}');
    } finally {
      (globalThis as Record<string, unknown>).document = origDocument;
      (globalThis as Record<string, unknown>).window = origWindow;
      URL.createObjectURL = origCreateObjectURL;
      URL.revokeObjectURL = origRevokeObjectURL;
    }
  });

  it('re-exports copyTextToClipboard from kinematics and updates button/toast in copyTextWithFeedback', async () => {
    assert.equal(kinematicsCopyTextToClipboard, copyTextToClipboard);

    const g = globalThis as Record<string, unknown>;
    const origNavigatorDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    const origWindow = g.window;
    let written = '';
    const scheduled: Array<{ fn: () => void; ms: number }> = [];
    const notifications: Array<[string, string | undefined]> = [];

    try {
      Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: {
          clipboard: {
            writeText: async (text: string) => {
              written = text;
            },
          },
        },
      });
      g.window = {
        setTimeout: (fn: () => void, ms: number) => {
          scheduled.push({ fn, ms });
          return 1;
        },
      };

      const fakeBtn = {
        textContent: 'Copy BibTeX',
        dataset: {} as Record<string, string>,
      } as unknown as HTMLButtonElement;

      const ok = await copyTextWithFeedback('@article{foo}', {
        button: fakeBtn,
        copiedLabel: 'Copied!',
        durationMs: 1200,
        onNotify: (t, s) => notifications.push([t, s]),
        notifyTitle: 'Copied BibTeX',
        notifySub: '1 entry',
      });

      assert.equal(ok, true);
      assert.equal(written, '@article{foo}');
      assert.equal(fakeBtn.textContent, 'Copied!');
      assert.deepEqual(notifications, [['Copied BibTeX', '1 entry']]);
      assert.equal(scheduled.length, 1);
      assert.equal(scheduled[0].ms, 1200);
      scheduled[0].fn();
      assert.equal(fakeBtn.textContent, 'Copy BibTeX');
    } finally {
      if (origNavigatorDesc) {
        Object.defineProperty(globalThis, 'navigator', origNavigatorDesc);
      } else {
        delete g.navigator;
      }
      g.window = origWindow;
    }
  });
});
