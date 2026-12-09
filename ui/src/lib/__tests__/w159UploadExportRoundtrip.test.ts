import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildCsvContent } from '../exportUtils';
import { parseSimpleFits2D } from '../fileDropRouter';
import {
  buildProvenanceJsonPayload,
  extractNumericPairs,
  parseDelimitedText,
  parseFitsBytes,
  parseHdf5Bytes,
  parseJsonDataset,
  parseUploadedBuffer,
} from '../toolkitRealTools';

function fitsCard(key: string, value: string): string {
  const lhs = `${key.padEnd(8, ' ')}= ${value}`;
  return lhs.padEnd(80, ' ').slice(0, 80);
}

function buildFitsHeaderBlock(cards: string[]): Uint8Array {
  const block = new Uint8Array(2880);
  block.fill(0x20);
  const enc = new TextEncoder();
  const all = [...cards, 'END'.padEnd(80, ' ')];
  all.forEach((card, idx) => {
    block.set(enc.encode(card.padEnd(80, ' ').slice(0, 80)), idx * 80);
  });
  return block;
}

describe('Wave 159: Real binary FITS, HDF5, CSV, and JSON upload + export round-trips', () => {
  it('round-trips exported RFC-4180 CSV and JSON provenance payloads through toolkit upload parsers', () => {
    const csv = buildCsvContent(
      ['wavelength_A', 'flux', 'flux_err', 'note'],
      [
        [1031.93, 0.92, 0.03, 'OVI 1032, core'],
        [1032.10, Number.NaN, 0.04, 'masked "bad" pixel'],
        [1032.25, Number.POSITIVE_INFINITY, 0.05, 'saturated'],
        [1032.40, 0.41, 0.03, 'wing'],
      ],
    );

    const parsed = parseDelimitedText('exported_spec.csv', csv);
    assert.equal(parsed.format, 'csv');
    assert.equal(parsed.rowCount, 4);
    assert.equal(parsed.rows[0].note, 'OVI 1032, core');
    assert.equal(parsed.rows[1].flux, null);
    assert.equal(parsed.rows[1].note, 'masked "bad" pixel');
    assert.equal(parsed.rows[2].flux, null);

    const pairs = extractNumericPairs(parsed, ['wavelength_A'], ['flux']);
    assert.ok(pairs);
    assert.deepEqual(pairs.xs, [1031.93, 1032.40]);
    assert.deepEqual(pairs.ys, [0.92, 0.41]);

    // Headerless CSV containing Inf / -Infinity / NaN in row 0 must not misclassify row 0 as header
    const headerless = '1.0,Inf,NaN\n2.0,-Infinity,4.5\n';
    const dsHeaderless = parseDelimitedText('raw.csv', headerless);
    assert.equal(dsHeaderless.rowCount, 2);
    assert.deepEqual(dsHeaderless.columns, ['col_1', 'col_2', 'col_3']);
    assert.equal(dsHeaderless.rows[0].col_2, null);
    assert.equal(dsHeaderless.rows[1].col_2, null);
    assert.equal(dsHeaderless.rows[1].col_3, 4.5);

    // Exported provenance JSON -> re-parsed via parseJsonDataset
    const exportedJson = JSON.stringify(
      buildProvenanceJsonPayload(
        {
          toolkit: 'colossus',
          engine_mode: 'upstream',
          engine_label: 'Upstream (colossus)',
          env_group: 'cgm',
          upstream_version: '1.3.5',
          uploaded_file: 'halos.csv',
          uploaded_rows: 2,
        },
        { redshift: 0.5 },
        { log10_mass: [12.0, 13.0], c200c: [7.8, 5.4] },
      ),
    );
    const reparsedJson = parseJsonDataset('colossus_export.json', exportedJson);
    assert.equal(reparsedJson.format, 'json');
    assert.ok(reparsedJson.rowCount >= 1);

    // Column-oriented JSON with a numeric array named "output" must NOT be misclassified as a wrapper
    const colWithOutput = parseJsonDataset(
      'io_columns.json',
      JSON.stringify({ input: [1, 2], output: [3, 4] }),
    );
    assert.equal(colWithOutput.rowCount, 2);
    assert.deepEqual(colWithOutput.columns, ['input', 'output']);
    assert.equal(colWithOutput.rows[1].output, 4);
  });

  it('parses 1D FITS primary arrays with BSCALE/BZERO, WCS CRVAL1/CDELT1/CRPIX1, and escaped quotes', () => {
    const header = buildFitsHeaderBlock([
      fitsCard('SIMPLE', '                   T'),
      fitsCard('BITPIX', '                 -32'),
      fitsCard('NAXIS', '                   1'),
      fitsCard('NAXIS1', '                   4'),
      fitsCard('OBJECT', "'Barnard''s Star'"),
      fitsCard('CRPIX1', '                 1.0'),
      fitsCard('CRVAL1', '              1215.0'),
      fitsCard('CDELT1', '                 0.5'),
      fitsCard('BSCALE', '                 2.0'),
      fitsCard('BZERO', '                10.0'),
      fitsCard('REDSHIFT', '                0.15'),
    ]);
    const data = new Uint8Array(2880);
    const dv = new DataView(data.buffer);
    dv.setFloat32(0, 1.0, false); // physical: 12.0
    dv.setFloat32(4, 2.5, false); // physical: 15.0
    dv.setFloat32(8, Number.NaN, false); // null
    dv.setFloat32(12, 4.0, false); // physical: 18.0

    const fitsBytes = new Uint8Array(header.length + data.length);
    fitsBytes.set(header, 0);
    fitsBytes.set(data, header.length);

    const ds = parseFitsBytes('spec_1d.fits', fitsBytes);
    assert.equal(ds.metadata.object, "Barnard's Star");
    assert.equal(ds.metadata.redshift, 0.15);
    assert.equal(ds.rowCount, 4);
    assert.equal(ds.rows[0].axis1, 1215.0);
    assert.equal(ds.rows[0].value, 12.0);
    assert.equal(ds.rows[1].axis1, 1215.5);
    assert.equal(ds.rows[1].value, 15.0);
    assert.equal(ds.rows[2].value, null);
    assert.equal(ds.rows[3].axis1, 1216.5);
    assert.equal(ds.rows[3].value, 18.0);
  });

  it('rejects truncated FITS tables/arrays, invalid HDF5 superblock versions, and malformed JSON/CSV', () => {
    // 1. Truncated FITS BINTABLE (header only, missing data block)
    const primary = buildFitsHeaderBlock([
      fitsCard('SIMPLE', '                   T'),
      fitsCard('BITPIX', '                   8'),
      fitsCard('NAXIS', '                   0'),
      fitsCard('EXTEND', '                   T'),
    ]);
    const extHeader = buildFitsHeaderBlock([
      fitsCard('XTENSION', "'BINTABLE'"),
      fitsCard('BITPIX', '                   8'),
      fitsCard('NAXIS', '                   2'),
      fitsCard('NAXIS1', '                  16'),
      fitsCard('NAXIS2', '                   5'),
      fitsCard('PCOUNT', '                   0'),
      fitsCard('GCOUNT', '                   1'),
      fitsCard('TFIELDS', '                   2'),
      fitsCard('TTYPE1', "'x'"),
      fitsCard('TFORM1', "'1D'"),
      fitsCard('TTYPE2', "'y'"),
      fitsCard('TFORM2', "'1D'"),
    ]);
    const truncatedBintable = new Uint8Array(primary.length + extHeader.length);
    truncatedBintable.set(primary, 0);
    truncatedBintable.set(extHeader, primary.length);
    assert.throws(() => parseFitsBytes('trunc.fits', truncatedBintable), /truncated/i);

    // 2. Truncated FITS 1D primary array
    const trunc1d = buildFitsHeaderBlock([
      fitsCard('SIMPLE', '                   T'),
      fitsCard('BITPIX', '                 -32'),
      fitsCard('NAXIS', '                   1'),
      fitsCard('NAXIS1', '                  10'),
    ]);
    assert.throws(() => parseFitsBytes('trunc1d.fits', trunc1d), /truncated/i);

    // 3. Invalid HDF5 superblock version (0xFF)
    const badVerH5 = new Uint8Array([0x89, 0x48, 0x44, 0x46, 0x0d, 0x0a, 0x1a, 0x0a, 0xff, 0, 0, 0]);
    assert.throws(() => parseHdf5Bytes('corrupt.hdf5', badVerH5), /superblock version/i);

    // 4. Malformed JSON & empty CSV
    assert.throws(() => parseJsonDataset('bad.json', '{broken'), /Invalid JSON/i);
    assert.throws(() => parseUploadedBuffer('empty.csv', new Uint8Array(0)), /No data rows/i);

    // 5. FitsWorkspace parseSimpleFits2D rejects truncated 2D FITS payload
    const trunc2d = buildFitsHeaderBlock([
      fitsCard('SIMPLE', '                   T'),
      fitsCard('BITPIX', '                 -32'),
      fitsCard('NAXIS', '                   2'),
      fitsCard('NAXIS1', '                   4'),
      fitsCard('NAXIS2', '                   4'),
    ]);
    assert.equal(parseSimpleFits2D(trunc2d.buffer as ArrayBuffer, 'trunc2d.fits'), null);
  });
});
