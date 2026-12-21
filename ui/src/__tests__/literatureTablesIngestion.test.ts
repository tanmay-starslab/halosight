import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isValidAdsBibcode } from '../data/literatureRegistry';
import {
  LITERATURE_TABLE_LIMITS,
  LiteratureTableError,
  convertLiteratureTableToObsUploadCsv,
  exportLiteratureTableToCsv,
  exportLiteratureTableToLatex,
  filterCuratedLiteratureTables,
  getCuratedLiteratureTableById,
  getCuratedLiteratureTables,
  isValidDoi,
  parseLiteratureTable,
  parseMeasurementCell,
  sanitizeExternalUrl,
  sanitizeTableText,
  toHaloSightOverlaySeries,
  toObsSurvey,
} from '../lib/literatureTables';

describe('Wave 87E: Measurement, error-bar, and limit-flag parsing', () => {
  it('parses plain numeric values including scientific notation and Unicode minus', () => {
    const plain = parseMeasurementCell('14.22');
    assert.ok(plain);
    assert.equal(plain.value, 14.22);
    assert.equal(plain.errLo, 0);
    assert.equal(plain.errHi, 0);
    assert.equal(plain.limitFlag, 'detection');
    assert.equal(plain.isAsymmetric, false);

    const sci = parseMeasurementCell('3.5E-4');
    assert.ok(sci);
    assert.ok(Math.abs(sci.value - 3.5e-4) < 1e-12);

    const neg = parseMeasurementCell('\u22120.45');
    assert.ok(neg);
    assert.equal(neg.value, -0.45);
  });

  it('parses symmetric error bars across ASCII, Unicode, and LaTeX notations', () => {
    for (const raw of ['14.68 +/- 0.08', '14.68 ± 0.08', '14.68 +- 0.08', '$14.68 \\pm 0.08$']) {
      const m = parseMeasurementCell(raw);
      assert.ok(m, `Expected parsed measurement for "${raw}"`);
      assert.equal(m.value, 14.68);
      assert.equal(m.errLo, 0.08);
      assert.equal(m.errHi, 0.08);
      assert.equal(m.limitFlag, 'detection');
      assert.equal(m.isAsymmetric, false);
    }
  });

  it('parses asymmetric error bars in space, slash, and LaTeX superscript/subscript formats', () => {
    const cases = [
      '14.22 +0.10 -0.11',
      '14.22 +0.10/-0.11',
      '14.22 -0.11 +0.10',
      '$14.22^{+0.10}_{-0.11}$',
      '$14.22_{-0.11}^{+0.10}$',
    ];
    for (const raw of cases) {
      const m = parseMeasurementCell(raw);
      assert.ok(m, `Expected parsed measurement for "${raw}"`);
      assert.equal(m.value, 14.22);
      assert.equal(m.errHi, 0.10);
      assert.equal(m.errLo, 0.11);
      assert.equal(m.limitFlag, 'detection');
      assert.equal(m.isAsymmetric, true);
    }
  });

  it('parses upper and lower limit flags accurately', () => {
    for (const raw of ['< 13.32', '<13.32', '<= 13.32', '≤ 13.32', '$\\le 13.32$']) {
      const m = parseMeasurementCell(raw);
      assert.ok(m, `Expected upper limit for "${raw}"`);
      assert.equal(m.value, 13.32);
      assert.equal(m.limitFlag, 'upper_limit');
    }

    for (const raw of ['> 18.75', '>18.75', '>= 18.75', '≥ 18.75', '$\\ge 18.75$']) {
      const m = parseMeasurementCell(raw);
      assert.ok(m, `Expected lower limit for "${raw}"`);
      assert.equal(m.value, 18.75);
      assert.equal(m.limitFlag, 'lower_limit');
    }
  });

  it('returns null for missing sentinels and non-numeric strings', () => {
    for (const raw of ['', '--', '---', 'N/A', 'NaN', '\u2014', 'J0910+1014', 'SF', null, undefined]) {
      assert.equal(parseMeasurementCell(raw), null);
    }
  });
});

describe('Wave 87E: Markdown, CSV, TSV, and JSON table ingestion', () => {
  it('parses Markdown pipe tables with Lodestone provenance metadata, units, and escaped pipes', () => {
    const md = [
      '# title: Lodestone CGM OVI Summary',
      '# bibcode: 2011Sci...334..948T',
      '# doi: 10.1126/science.1209840',
      '# source: lodestone.wiki',
      '# source_url: https://lodestone.wiki/ISM--and--Gas/circumgalactic-medium',
      '',
      '| Sightline | b [kpc] | logN(OVI) [dex] | Notes |',
      '|---|---:|---:|---|',
      '| J0910+1014 | 37 | 14.68 +/- 0.08 | SF \\| inner |',
      '| J1419+4207 | 82 | < 13.75 | Passive |',
      '| J1233+4758 | 147 | 14.21 +0.12 -0.09 | SF |',
    ].join('\n');

    const table = parseLiteratureTable(md);
    assert.equal(table.format, 'markdown');
    assert.equal(table.title, 'Lodestone CGM OVI Summary');
    assert.equal(table.provenance.bibcode, '2011Sci...334..948T');
    assert.equal(
      table.provenance.adsUrl,
      'https://ui.adsabs.harvard.edu/abs/2011Sci...334..948T/abstract',
    );
    assert.equal(table.provenance.doi, '10.1126/science.1209840');
    assert.equal(table.provenance.doiUrl, 'https://doi.org/10.1126/science.1209840');
    assert.equal(table.provenance.sourceLabel, 'lodestone.wiki');
    assert.equal(
      table.provenance.sourceUrl,
      'https://lodestone.wiki/ISM--and--Gas/circumgalactic-medium',
    );

    assert.equal(table.columns.length, 4);
    assert.equal(table.columns[1].unit, 'kpc');
    assert.equal(table.columns[1].kind, 'numeric');
    assert.equal(table.columns[2].unit, 'dex');
    assert.equal(table.columns[2].hasErrors, true);
    assert.equal(table.columns[2].hasLimits, true);
    assert.equal(table.rows.length, 3);
    assert.equal(table.rows[0].Notes.raw, 'SF | inner');
    assert.equal(table.rows[1].logN_OVI.measurement?.limitFlag, 'upper_limit');
    assert.equal(table.rows[2].logN_OVI.measurement?.errHi, 0.12);
    assert.equal(table.rows[2].logN_OVI.measurement?.errLo, 0.09);
  });

  it('parses RFC-4180 CSV with quoted commas, escaped quotes, and # metadata comments', () => {
    const csv = [
      '# title: COS-Dwarfs Custom Export',
      '# bibcode: 2014ApJ...796..136B',
      '# citation: Bordoloi et al. (2014), ApJ, 796, 136',
      'sightline,b_rvir [R_vir],logN_CIV [dex],note',
      '"PG1216+069","0.11","14.22 +0.10 -0.11","Sub-L*, ""SF"" halo"',
      'J1524+0958,0.52,< 13.32,Upper limit',
    ].join('\n');

    const table = parseLiteratureTable(csv);
    assert.equal(table.format, 'csv');
    assert.equal(table.provenance.bibcode, '2014ApJ...796..136B');
    assert.equal(table.rows.length, 2);
    assert.equal(table.rows[0].note.raw, 'Sub-L*, "SF" halo');
    assert.equal(table.rows[0].logN_CIV.measurement?.errHi, 0.10);
    assert.equal(table.rows[1].logN_CIV.measurement?.limitFlag, 'upper_limit');
  });

  it('auto-detects and parses TSV tables', () => {
    const tsv = [
      '# bibcode: 2021MNRAS.506..877Z',
      'sightline\tb_rvir [R_vir]\tlogN_HI [dex]',
      'CUBS-J0028\t0.12\t> 18.75',
      'CUBS-J0110\t0.21\t17.60 +0.24 -0.22',
    ].join('\n');

    const table = parseLiteratureTable(tsv);
    assert.equal(table.format, 'tsv');
    assert.equal(table.provenance.bibcode, '2021MNRAS.506..877Z');
    assert.equal(table.rows[0].logN_HI.measurement?.limitFlag, 'lower_limit');
    assert.equal(table.rows[1].logN_HI.measurement?.value, 17.60);
  });

  it('parses JSON array-of-objects and structured Lodestone-style JSON with measurement objects', () => {
    const lodestoneJson = JSON.stringify({
      title: 'Lodestone Structured Survey Table',
      meta: {
        bibcode: '2014ApJ...792....8W',
        doi: '10.1088/0004-637X/792/1/8',
        source: 'lodestone.wiki',
      },
      columns: [
        { key: 'sightline', label: 'Sightline' },
        { key: 'b_rvir', label: 'b/R_vir', unit: 'R_vir' },
        { key: 'logN_HI', label: 'log N(HI)', unit: 'dex' },
      ],
      data: [
        ['J0910+1014', 0.14, { value: 18.45, err_hi: 0.35, err_lo: 0.25 }],
        ['J1419+4207', 0.31, { value: 13.6, limit: 'upper_limit' }],
      ],
    });

    const table = parseLiteratureTable(lodestoneJson);
    assert.equal(table.format, 'json');
    assert.equal(table.title, 'Lodestone Structured Survey Table');
    assert.equal(table.provenance.bibcode, '2014ApJ...792....8W');
    assert.equal(table.columns[1].unit, 'R_vir');
    assert.equal(table.rows[0].b_R_vir.measurement?.value, 0.14);
    assert.equal(table.rows[0].log_N_HI.measurement?.errHi, 0.35);
    assert.equal(table.rows[0].log_N_HI.measurement?.errLo, 0.25);
    assert.equal(table.rows[1].log_N_HI.measurement?.limitFlag, 'upper_limit');

    // Simple array of row objects
    const arrayJson = JSON.stringify([
      { sightline: 'A', b_kpc: 25, logN_OVI: '14.5 +/- 0.1' },
      { sightline: 'B', b_kpc: 60, logN_OVI: '< 13.8' },
    ]);
    const simpleTable = parseLiteratureTable(arrayJson);
    assert.equal(simpleTable.format, 'json');
    assert.equal(simpleTable.rows.length, 2);
    assert.equal(simpleTable.rows[0].logN_OVI.measurement?.errHi, 0.1);
  });
});

describe('Wave 87E: Bounded parsing, malformed rejection, and XSS sanitization', () => {
  it('rejects empty, oversized, too-many-rows, and too-many-columns inputs', () => {
    assert.throws(
      () => parseLiteratureTable('   \n  '),
      (err: unknown) => err instanceof LiteratureTableError && err.code === 'EMPTY_INPUT',
    );

    const oversized = `a,b\n${'1,2\n'.repeat(200)}`;
    assert.throws(
      () => parseLiteratureTable(oversized, { maxBytes: 128 }),
      (err: unknown) => err instanceof LiteratureTableError && err.code === 'INPUT_TOO_LARGE',
    );

    const manyRows = `x,y\n${Array.from({ length: 12 }, (_, i) => `${i},${i * 2}`).join('\n')}`;
    assert.throws(
      () => parseLiteratureTable(manyRows, { maxRows: 5 }),
      (err: unknown) => err instanceof LiteratureTableError && err.code === 'TOO_MANY_ROWS',
    );

    const manyColsHeader = Array.from({ length: 10 }, (_, i) => `c${i}`).join(',');
    const manyColsRow = Array.from({ length: 10 }, (_, i) => `${i}`).join(',');
    assert.throws(
      () => parseLiteratureTable(`${manyColsHeader}\n${manyColsRow}`, { maxColumns: 4 }),
      (err: unknown) => err instanceof LiteratureTableError && err.code === 'TOO_MANY_COLUMNS',
    );

    assert.ok(LITERATURE_TABLE_LIMITS.maxBytes >= 256 * 1024);
    assert.ok(LITERATURE_TABLE_LIMITS.maxRows >= 500);
    assert.ok(LITERATURE_TABLE_LIMITS.maxColumns >= 32);
  });

  it('rejects malformed Markdown, CSV, and JSON inputs cleanly', () => {
    assert.throws(
      () => parseLiteratureTable('| a | b |\n| 1 | 2 |', { format: 'markdown' }),
      (err: unknown) => err instanceof LiteratureTableError && err.code === 'MALFORMED_TABLE',
    );

    assert.throws(
      () => parseLiteratureTable('a,b\n"unterminated,2', { format: 'csv' }),
      (err: unknown) => err instanceof LiteratureTableError && err.code === 'MALFORMED_TABLE',
    );

    assert.throws(
      () => parseLiteratureTable('{ invalid json', { format: 'json' }),
      (err: unknown) => err instanceof LiteratureTableError && err.code === 'INVALID_JSON',
    );
  });

  it('sanitizes XSS payloads, blocks unsafe URLs, ignores invalid bibcodes/DOIs, and resists prototype pollution', () => {
    assert.equal(sanitizeTableText('<script>alert(1)</script>Hello <b>World</b>'), 'Hello World');
    assert.equal(sanitizeTableText('javascript:alert(1)'), 'alert(1)');
    assert.equal(sanitizeExternalUrl('javascript:alert(1)'), undefined);
    assert.equal(sanitizeExternalUrl('data:text/html,<script>x</script>'), undefined);
    assert.equal(sanitizeExternalUrl('https://lodestone.wiki/cgm'), 'https://lodestone.wiki/cgm');

    const hostileJson =
      '[{"__proto__":{"polluted":true},"name":"<img src=x onerror=alert(1)>QSO-1","val":"< 13.5"}]';
    const table = parseLiteratureTable(hostileJson, {
      provenance: {
        bibcode: 'NOT-A-BIBCODE',
        doi: 'not-a-doi',
        sourceUrl: 'javascript:evil()',
      },
    });

    assert.equal(({} as Record<string, unknown>).polluted, undefined);
    assert.equal(table.rows[0].name.raw, 'QSO-1');
    assert.equal(table.rows[0].val.measurement?.limitFlag, 'upper_limit');
    assert.equal(table.provenance.bibcode, undefined);
    assert.equal(table.provenance.doi, undefined);
    assert.equal(table.provenance.sourceUrl, undefined);
    assert.ok(table.warnings.length >= 3);
  });
});

describe('Wave 87E: Built-in curated starter catalog provenance & overlay conversion', () => {
  it('ships classic CGM, ICM, and IGM survey tables with verified ADS bibcodes and DOIs', () => {
    const tables = getCuratedLiteratureTables();
    assert.ok(tables.length >= 5);

    const ids = new Set(tables.map((t) => t.id));
    assert.ok(ids.has('cos_halos_werk14_tumlinson11'));
    assert.ok(ids.has('cos_dwarfs_bordoloi14'));
    assert.ok(ids.has('cubs_zahedy21_chen20'));
    assert.ok(ids.has('accept_cavagnolo09_icm'));
    assert.ok(ids.has('becker13_igm_lya_tau'));

    for (const table of tables) {
      assert.ok(table.provenance.bibcode, `Missing bibcode for ${table.id}`);
      assert.ok(
        isValidAdsBibcode(table.provenance.bibcode),
        `Invalid ADS bibcode "${table.provenance.bibcode}" for ${table.id}`,
      );
      assert.ok(
        table.provenance.adsUrl?.startsWith('https://ui.adsabs.harvard.edu/abs/'),
        `Missing ADS URL for ${table.id}`,
      );
      assert.ok(table.provenance.doi && isValidDoi(table.provenance.doi), `Invalid DOI for ${table.id}`);
      assert.ok(table.rows.length >= 4, `Expected >= 4 rows in ${table.id}`);

      // Every curated table must convert cleanly to a HaloSight overlay series & ObsSurvey
      const series = toHaloSightOverlaySeries(table, table.defaultMapping);
      assert.ok(series.points.length >= 4);
      const survey = toObsSurvey(table, table.defaultMapping);
      assert.equal(survey.bibcode, table.provenance.bibcode);
      assert.equal(survey.points.length, series.points.length);
      assert.equal(survey.is_custom, true);
    }
  });

  it('filters curated tables by regime and free-text query', () => {
    const cgmTables = filterCuratedLiteratureTables({ regime: 'CGM' });
    assert.ok(cgmTables.length >= 3);
    assert.ok(cgmTables.every((t) => t.regime === 'CGM'));

    const cubsMatches = filterCuratedLiteratureTables({ query: 'Zahedy' });
    assert.equal(cubsMatches.length, 1);
    assert.equal(cubsMatches[0].id, 'cubs_zahedy21_chen20');
  });
});

describe('Wave 87E: Overlay series conversion and CSV / LaTeX exports', () => {
  it('converts parsed tables to HaloSight overlay series with exact limit and error counts', () => {
    const cubs = getCuratedLiteratureTableById('cubs_zahedy21_chen20');
    assert.ok(cubs);

    const series = toHaloSightOverlaySeries(cubs, cubs.defaultMapping);
    assert.equal(series.stats.nTotal, 5);
    assert.equal(series.stats.nDetections, 3);
    assert.equal(series.stats.nLowerLimits, 1);
    assert.equal(series.stats.nUpperLimits, 1);
    assert.equal(series.stats.nSkipped, 0);
    assert.deepEqual(series.ions, ['HI']);
    assert.equal(series.points[0].x, 0.12);
    assert.equal(series.points[0].x_alt, 26);
    assert.equal(series.points[0].limit_flag, 'lower_limit');
    assert.equal(series.points[1].y, 17.6);
    assert.equal(series.points[1].y_err_hi, 0.24);
    assert.equal(series.points[1].y_err_lo, 0.22);

    assert.throws(
      () => toHaloSightOverlaySeries(cubs, { xColumn: 'b_rvir', yColumn: 'does_not_exist' }),
      (err: unknown) => err instanceof LiteratureTableError && err.code === 'MISSING_COLUMN',
    );
  });

  it('exports cleanly to round-trip CSV and escaped LaTeX tabular', () => {
    const cosHalos = getCuratedLiteratureTableById('cos_halos_werk14_tumlinson11');
    assert.ok(cosHalos);

    const csv = exportLiteratureTableToCsv(cosHalos, { includeProvenanceComments: true });
    assert.ok(csv.includes('# bibcode: 2014ApJ...792....8W'));
    assert.ok(csv.includes('16.35 +0.32 -0.28'));
    assert.ok(csv.includes('< 13.62'));

    // Round-trip re-ingestion preserves provenance and row count
    const reparsed = parseLiteratureTable(csv);
    assert.equal(reparsed.format, 'csv');
    assert.equal(reparsed.provenance.bibcode, '2014ApJ...792....8W');
    assert.equal(reparsed.rows.length, cosHalos.rows.length);

    const latex = exportLiteratureTableToLatex(cosHalos);
    assert.ok(latex.includes('\\begin{table}[htbp]'));
    assert.ok(latex.includes('\\begin{tabular}{'));
    assert.ok(latex.includes('\\toprule'));
    assert.ok(latex.includes('\\bottomrule'));
    assert.ok(latex.includes('2014ApJ...792....8W'));
    assert.ok(latex.includes('$16.35^{+0.32}_{-0.28}$'));
    assert.ok(latex.includes('$14.71 \\pm 0.08$'));
    assert.ok(latex.includes('$< 13.62$'));
    assert.ok(latex.includes('$> 19.25$'));
    // Underscores in column headers are escaped for LaTeX safety
    assert.ok(latex.includes('logN\\_OVI'));
  });

  it('handles HTML comment metadata delimiters, deep-frozen curated cache, nested XSS, CSV edge cases, and ObsUpload conversion', () => {
    // 1. Closing HTML comment delimiters `-->` are stripped from Markdown metadata
    const mdWithHtmlComments = [
      '<!-- title: Commented Survey -->',
      '<!-- bibcode: 2011Sci...334..948T -->',
      '<!-- doi: 10.1126/science.1209840 -->',
      '| b_rvir | logN_OVI |',
      '|---:|---:|',
      '| 0.15 | 14.84 +0.08 -0.09 |',
    ].join('\n');
    const parsedHtmlComment = parseLiteratureTable(mdWithHtmlComments);
    assert.equal(parsedHtmlComment.title, 'Commented Survey');
    assert.equal(parsedHtmlComment.provenance.bibcode, '2011Sci...334..948T');
    assert.equal(parsedHtmlComment.provenance.doi, '10.1126/science.1209840');

    // 2. Cached curated catalog is deeply frozen against caller mutation
    const curated = getCuratedLiteratureTables();
    assert.ok(Object.isFrozen(curated));
    assert.ok(Object.isFrozen(curated[0].rows));
    assert.throws(
      () => {
        (curated[0].rows as unknown[]).pop();
      },
      (err: unknown) => err instanceof TypeError,
    );

    // 3. Reconciled COS-Halos J1233+4758 matches obs_benchmarks.rs coordinates
    const cosHalos = getCuratedLiteratureTableById('cos_halos_werk14_tumlinson11');
    assert.ok(cosHalos);
    const j1233 = cosHalos.rows.find((r) => r.sightline.raw === 'J1233+4758');
    assert.ok(j1233);
    assert.equal(j1233.b_rvir.measurement?.value, 0.24);
    assert.equal(j1233.b_kpc.measurement?.value, 62);
    assert.equal(j1233.logN_OVI.measurement?.value, 14.55);

    // 4. Nested XSS payloads and protocol smuggling do not survive fixed-point sanitization
    assert.equal(
      sanitizeTableText('<sc<img src=x>ript>alert(1)</sc<img src=x>ript>Safe'),
      'Safe',
    );
    assert.equal(sanitizeTableText('java<script></script>script:alert(1)'), 'alert(1)');
    assert.equal(sanitizeTableText('javascript:javascript:alert(1)'), 'alert(1)');

    // 5. Leading blank lines before CSV # comments and spaces before quoted fields
    const paddedCsv = '\n\n# bibcode: 2014ApJ...796..136B\nsightline,note,val\nPG1216, "a, b", 14.2\n';
    const parsedCsv = parseLiteratureTable(paddedCsv);
    assert.equal(parsedCsv.provenance.bibcode, '2014ApJ...796..136B');
    assert.equal(parsedCsv.rows[0].note.raw, 'a, b');

    // 6. JSON prototype property isolation
    const protoJson = JSON.stringify({
      columns: ['constructor', 'toString', 'val'],
      rows: [{ val: 12.5 }],
    });
    const parsedProto = parseLiteratureTable(protoJson);
    assert.equal(parsedProto.rows[0].col_1.raw, '');
    const toStringCell = Object.getOwnPropertyDescriptor(parsedProto.rows[0], 'toString')?.value as
      | { raw: string }
      | undefined;
    assert.equal(toStringCell?.raw, '');
    assert.equal(parsedProto.rows[0].val.measurement?.value, 12.5);

    // 7. ObsOverlayPicker upload CSV conversion from Markdown pipe table
    const upload = convertLiteratureTableToObsUploadCsv(mdWithHtmlComments, {
      domain: 'cgm_radial',
      defaultIon: 'OVI',
    });
    assert.equal(upload.format, 'markdown');
    assert.equal(upload.bibcode, '2011Sci...334..948T');
    assert.ok(upload.csvText.includes('# citation: ADS: 2011Sci...334..948T'));
    assert.ok(upload.csvText.includes('x,y,y_err_lo,y_err_hi,limit,ion,sub_sample,label'));
    assert.ok(upload.csvText.includes('0.15,14.84,0.09,0.08,=,OVI,,'));
  });

  it('hardens DOI, provenance, JSON measurement errors, non-finite table cells, and prototype lookups', () => {
    assert.equal(isValidDoi(null as unknown as string), false);
    assert.equal(isValidDoi(undefined as unknown as string), false);
    assert.equal(isValidDoi(12345 as unknown as string), false);
    assert.equal(sanitizeTableText('abcdef', -5), '');
    assert.equal(sanitizeTableText('abcdef', Number.NaN), 'abcdef');

    // Non-string provenance overrides and invalid/fractional (< 1) limits fall back safely
    const parsedBadProv = parseLiteratureTable('x,y\n1,2\n', {
      maxBytes: Number.NaN,
      maxRows: -1,
      maxColumns: 0,
      provenance: {
        bibcode: 12345 as unknown as string,
        doi: {} as unknown as string,
        secondaryBibcodes: ['2014ApJ...792....8W', null as unknown as string, 99 as unknown as string],
      },
    });
    assert.equal(parsedBadProv.provenance.bibcode, undefined);
    assert.equal(parsedBadProv.provenance.doi, undefined);
    assert.deepEqual(parsedBadProv.provenance.secondaryBibcodes, ['2014ApJ...792....8W']);

    const parsedFractionalLimits = parseLiteratureTable('x,y\n1,2\n', {
      maxBytes: 0.5,
      maxRows: 0.5,
      maxColumns: 0.5,
    });
    assert.equal(parsedFractionalLimits.rows.length, 1);

    // Prototype keys in curated table lookup return undefined safely
    for (const key of ['__proto__', 'constructor', 'toString', 'hasOwnProperty']) {
      assert.equal(getCuratedLiteratureTableById(key), undefined);
    }

    // Overflowing numeric strings return null instead of Infinity
    assert.equal(parseMeasurementCell('1e500'), null);
    assert.equal(parseMeasurementCell('< 1e500'), null);
    assert.equal(parseMeasurementCell('14.2 +/- 1e500'), null);

    // Structured JSON cells with null/non-finite error fields retain finite value and valid one-sided errors
    // (Note: JSON.stringify serializes Number.NaN as null.)
    const nonFiniteErrJson = JSON.stringify({
      columns: ['x', 'y'],
      rows: [
        [1, { value: 14.2, err_hi: Number.NaN, err_lo: 0.1 }],
        [2, { value: 14.5, err_hi: 0.15, err_lo: null }],
        [3, { value: 13.8, err: 'bad' }],
      ],
    });
    const parsedJson = parseLiteratureTable(nonFiniteErrJson);
    assert.equal(parsedJson.rows[0].y.measurement?.value, 14.2);
    assert.equal(parsedJson.rows[0].y.measurement?.errHi, 0);
    assert.equal(parsedJson.rows[0].y.measurement?.errLo, 0.1);
    assert.equal(parsedJson.rows[1].y.measurement?.value, 14.5);
    assert.equal(parsedJson.rows[1].y.measurement?.errHi, 0.15);
    assert.equal(parsedJson.rows[1].y.measurement?.errLo, 0);
    assert.equal(parsedJson.rows[2].y.measurement?.value, 13.8);
    assert.equal(parsedJson.rows[2].y.measurement?.errHi, 0);
    assert.equal(parsedJson.rows[2].y.measurement?.errLo, 0);

    // Manually constructed table with plain row objects and NaN/Inf cells never leaks prototype props or NaN points
    const manualTable = {
      id: 'manual',
      title: 'Manual',
      format: 'json' as const,
      provenance: {},
      columns: [
        { key: 'x', label: 'x', kind: 'numeric' as const, hasErrors: false, hasLimits: false },
        { key: 'y', label: 'y', kind: 'numeric' as const, hasErrors: true, hasLimits: false },
        { key: 'toString', label: 'toString', kind: 'string' as const, hasErrors: false, hasLimits: false },
      ],
      rows: [
        {
          x: { raw: '1', measurement: { value: 1, errLo: 0, errHi: 0, limitFlag: 'detection' as const, isAsymmetric: false, raw: '1' } },
          y: { raw: '14', measurement: { value: 14, errLo: Number.NaN, errHi: -2, limitFlag: 'detection' as const, isAsymmetric: false, raw: '14' } },
        },
        {
          x: { raw: 'NaN', measurement: { value: Number.NaN, errLo: 0, errHi: 0, limitFlag: 'detection' as const, isAsymmetric: false, raw: 'NaN' } },
          y: { raw: '15', measurement: { value: 15, errLo: 0, errHi: 0, limitFlag: 'detection' as const, isAsymmetric: false, raw: '15' } },
        },
        {
          x: { raw: '2', measurement: { value: 2, errLo: 0, errHi: 0, limitFlag: 'detection' as const, isAsymmetric: false, raw: '2' } },
          y: { raw: 'Inf', measurement: { value: Number.POSITIVE_INFINITY, errLo: 0, errHi: 0, limitFlag: 'detection' as const, isAsymmetric: false, raw: 'Inf' } },
        },
      ],
      warnings: [],
    };
    const series = toHaloSightOverlaySeries(manualTable, {
      xColumn: 'x',
      yColumn: 'y',
      labelColumn: 'toString',
    });
    assert.equal(series.stats.nTotal, 1);
    assert.equal(series.stats.nSkipped, 2);
    assert.equal(series.points[0].y_err_lo, 0);
    assert.equal(series.points[0].y_err_hi, 0);
    assert.equal(series.points[0].label, null);

    const csvOut = exportLiteratureTableToCsv(manualTable);
    assert.ok(!csvOut.includes('function toString'));
    assert.ok(!csvOut.includes('NaN'));
    assert.ok(!csvOut.includes('Infinity'));

    const texOut = exportLiteratureTableToLatex(manualTable, { maxRows: Number.NaN });
    assert.ok(texOut.includes('14'));
    assert.ok(!texOut.includes('function toString'));
    assert.ok(!texOut.includes('NaN'));
    assert.ok(!texOut.includes('Infinity'));

    // Non-string column lookup fails cleanly with LiteratureTableError('MISSING_COLUMN')
    assert.throws(
      () => toHaloSightOverlaySeries(manualTable, { xColumn: null as unknown as string, yColumn: 'y' }),
      (err: unknown) => err instanceof LiteratureTableError && err.code === 'MISSING_COLUMN',
    );
  });
});
