import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  MAX_DROPPED_FITS_BYTES,
  MAX_DROPPED_TEXT_BYTES,
  basenameOfPath,
  checkDroppedFileSize,
  classifyDroppedFile,
  decompressGzipBuffer,
  extractFileExtension,
  getFolderDropRejectionMessage,
  isBrowserDirectoryEntry,
  isGzipBuffer,
  parseHdf5ShardName,
  parseSimpleFits2D,
  parseSpectrumTableText,
  pickPrimaryDroppedFile,
  planMultiFileDrop,
} from '../fileDropRouter';

describe('fileDropRouter sanitization and edge-case hardening', () => {
  it('sanitizes paths, trailing whitespace/slashes, control characters, and dot-only segments', () => {
    assert.equal(basenameOfPath('   /data/sims/output_00001/   '), 'output_00001');
    assert.equal(basenameOfPath('C:\\fakepath\\halo.fits'), 'halo.fits');
    assert.equal(basenameOfPath('dir/foo\r\nbar.fits'), 'foobar.fits');
    assert.equal(basenameOfPath(''), '');
    assert.equal(basenameOfPath('   '), '');
    assert.equal(basenameOfPath('/'), '');
    assert.equal(basenameOfPath('///'), '');
    assert.equal(basenameOfPath('\\\\'), '');
    assert.equal(basenameOfPath('.'), '');
    assert.equal(basenameOfPath('..'), '');
    assert.equal(basenameOfPath('/data/..'), '');
    assert.equal(basenameOfPath('/data/dir/ . '), '');
    assert.equal(basenameOfPath(null as unknown as string), '');
    assert.equal(basenameOfPath(undefined as unknown as string), '');
  });

  it('rejects bare gzip dotfiles and invalid/null-byte filenames during classification', () => {
    for (const bare of ['.fits.gz', '.fit.gz', '.fts.gz']) {
      assert.equal(extractFileExtension(bare), '.gz', bare);
      const route = classifyDroppedFile(bare);
      assert.equal(route.supported, false, bare);
      assert.equal(route.category, 'unknown', bare);
    }
    for (const bare of ['.fits', 'file.', '.hidden']) {
      assert.equal(extractFileExtension(bare), '', bare);
      const route = classifyDroppedFile(bare);
      assert.equal(route.supported, false, bare);
      assert.equal(route.category, 'unknown', bare);
    }

    assert.equal(extractFileExtension('a.fits.gz'), '.fits.gz');
    assert.equal(extractFileExtension('a.FIT.GZ'), '.fit.gz');
    assert.equal(extractFileExtension('a.fts.gz'), '.fts.gz');

    for (const bad of [
      'evil.exe\0.fits',
      'shell.sh\0.csv',
      '',
      '   ',
      '///',
      '.',
      '..',
      null as unknown as string,
      undefined as unknown as string,
    ]) {
      const route = classifyDroppedFile(bad);
      assert.equal(route.supported, false, String(bad));
      assert.equal(route.category, 'unknown', String(bad));
    }

    const sanitizedRoute = classifyDroppedFile('dir/my\r\ngalaxy.fits');
    assert.equal(sanitizedRoute.supported, true);
    assert.equal(sanitizedRoute.filename, 'mygalaxy.fits');

    const spacedDir = classifyDroppedFile('/data/sims/snapdir_099/   ');
    assert.equal(spacedDir.category, 'hdf5');
    assert.equal(spacedDir.filename, 'snapdir_099');
  });

  it('handles empty, null, malformed, and cross-directory multi-file drops safely', () => {
    assert.deepEqual(planMultiFileDrop([], (x: string) => x), {
      routes: [],
      unsupported: [],
      collapsedShardGroups: 0,
    });
    assert.deepEqual(planMultiFileDrop(null as unknown as string[], (x) => x), {
      routes: [],
      unsupported: [],
      collapsedShardGroups: 0,
    });

    const mixed = planMultiFileDrop(
      [
        null as unknown as { name: string },
        undefined as unknown as { name: string },
        { name: '' },
        { name: '   ' },
        { name: '///' },
        { name: '..' },
        { name: 'notes.pdf' },
        { name: 'regions.reg' },
        { name: 'cutout.fits' },
      ],
      (item) => item.name,
    );
    assert.deepEqual(
      mixed.routes.map((r) => r.name),
      ['cutout.fits', 'regions.reg'],
    );
    assert.deepEqual(
      mixed.unsupported.map((u) => u.name),
      ['notes.pdf'],
    );

    // Same shard filename in two different directories must NOT collapse together
    const distinctDirs = planMultiFileDrop(
      ['/simA/snap_099.0.hdf5', '/simB/snap_099.1.hdf5', '/simA/snap_099.2.hdf5'],
      (p) => p,
    );
    assert.equal(distinctDirs.collapsedShardGroups, 1);
    assert.deepEqual(
      distinctDirs.routes.map((r) => r.item),
      ['/simA/snap_099.0.hdf5', '/simB/snap_099.1.hdf5'],
    );

    // Root-level '/snap_099.0.hdf5' and relative 'snap_099.1.hdf5' stay in distinct dir keys
    const rootVsRelative = planMultiFileDrop(['/snap_099.0.hdf5', 'snap_099.1.hdf5'], (p) => p);
    assert.equal(rootVsRelative.collapsedShardGroups, 0);
    assert.deepEqual(
      rootVsRelative.routes.map((r) => r.item),
      ['/snap_099.0.hdf5', 'snap_099.1.hdf5'],
    );

    // Overflowing shard index and null byte return null
    assert.equal(parseHdf5ShardName('snap.999999999999999999999.hdf5'), null);
    assert.equal(parseHdf5ShardName('snap.0\0.hdf5'), null);

    // pickPrimaryDroppedFile handles empty/null/slash-only lists
    assert.equal(pickPrimaryDroppedFile([]), null);
    assert.equal(pickPrimaryDroppedFile(['   ', '///', '..']), null);
    assert.equal(pickPrimaryDroppedFile(null as unknown as string[]), null);
  });

  it('guards null files and invalid sizes in directory detection and size checks', () => {
    assert.equal(isBrowserDirectoryEntry(null as unknown as { name: string; size: number }), false);
    assert.equal(
      isBrowserDirectoryEntry(
        { name: 'output_00001', size: 0, type: '' },
        {
          webkitGetAsEntry: () => {
            throw new Error('blocked');
          },
        },
      ),
      true,
    );

    assert.match(getFolderDropRejectionMessage('..'), /Folder "folder"/);
    assert.match(getFolderDropRejectionMessage('dir/\r\noutput_00001/'), /Folder "output_00001"/);

    // Null file metadata rejected cleanly
    assert.equal(checkDroppedFileSize(null as unknown as { name: string; size: number }).allowed, false);

    // Boundary values: exact limit allowed, +1 rejected
    assert.equal(checkDroppedFileSize({ name: 'ok.fits', size: MAX_DROPPED_FITS_BYTES }).allowed, true);
    assert.equal(checkDroppedFileSize({ name: 'big.fits', size: MAX_DROPPED_FITS_BYTES + 1 }).allowed, false);
    assert.equal(checkDroppedFileSize({ name: 'ok.csv', size: MAX_DROPPED_TEXT_BYTES }).allowed, true);
    assert.equal(checkDroppedFileSize({ name: 'big.csv', size: MAX_DROPPED_TEXT_BYTES + 1 }).allowed, false);

    // NaN, negative, and Infinity sizes must NOT be coerced to 0 and allowed
    for (const badSize of [Number.NaN, -1, Number.POSITIVE_INFINITY]) {
      assert.equal(checkDroppedFileSize({ name: 'spec.csv', size: badSize }).allowed, false, String(badSize));
      assert.equal(checkDroppedFileSize({ name: 'snap.hdf5', size: badSize }).allowed, false, String(badSize));
    }

    // Empty filename falls back cleanly in message
    const emptyNameOversized = checkDroppedFileSize(
      { name: '', size: MAX_DROPPED_TEXT_BYTES + 5 },
      {
        category: 'ds9-region',
        targetWorkspace: 'fits',
        loader: 'ds9-region',
        label: 'DS9 Region File',
        filename: '',
        extension: '.reg',
        supported: true,
      },
    );
    assert.equal(emptyNameOversized.allowed, false);
    assert.match(emptyNameOversized.message ?? '', /^file \(/);
  });

  it('guards null/empty/invalid inputs in gzip, FITS, and spectrum table parsers', async () => {
    assert.equal(isGzipBuffer(null as unknown as ArrayBuffer), false);
    assert.equal(isGzipBuffer(new ArrayBuffer(1)), false);
    assert.equal(await decompressGzipBuffer(null as unknown as ArrayBuffer), null);
    assert.equal(await decompressGzipBuffer(new ArrayBuffer(0)), null);

    if (typeof CompressionStream !== 'undefined' && typeof DecompressionStream !== 'undefined') {
      const payload = new Uint8Array(64).fill(42);
      const gz = await new Response(
        new Blob([payload]).stream().pipeThrough(new CompressionStream('gzip')),
      ).arrayBuffer();
      // NaN or negative maxBytes must fail closed instead of bypassing the cap
      assert.equal(await decompressGzipBuffer(gz, Number.NaN), null);
      assert.equal(await decompressGzipBuffer(gz, -1), null);
      assert.equal(await decompressGzipBuffer(gz, Number.POSITIVE_INFINITY), null);
      const roundTrip = await decompressGzipBuffer(gz, 128);
      assert.ok(roundTrip !== null);
      assert.equal(roundTrip.byteLength, 64);
    }

    assert.equal(parseSimpleFits2D(null as unknown as ArrayBuffer), null);
    assert.equal(parseSpectrumTableText('', 'spec.csv'), null);
    assert.equal(parseSpectrumTableText(null as unknown as string, 'spec.csv'), null);

    const parsed = parseSpectrumTableText(
      'vel,flux\n-100,1\n-50,0.5\n0,0.2\n50,0.8\n100,1\n',
      '/tmp/dir/spec\r\n.csv',
    );
    assert.ok(parsed !== null);
    assert.equal(parsed.filename, 'spec.csv');
  });
});
