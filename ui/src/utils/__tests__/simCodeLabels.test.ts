import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { formatSimCodeLabel, resolveSnapshotSuiteLabel, SIM_CODE_LABELS } from '../simCodeLabels';

describe('simCodeLabels and yt reader formatting', () => {
  it('maps raw YtGeneric and AMR enum names to readable labels', () => {
    assert.equal(SIM_CODE_LABELS.ytgeneric, 'Read via yt');
    assert.equal(formatSimCodeLabel('YtGeneric'), 'Read via yt');
    assert.equal(formatSimCodeLabel('amr-yt'), 'Read via yt');
    assert.equal(formatSimCodeLabel('AthenaPP'), 'Athena++');
    assert.equal(formatSimCodeLabel('Ramses'), 'RAMSES AMR');
    assert.equal(formatSimCodeLabel('Enzo'), 'Enzo AMR');
  });

  it('prefers the bridge reader string over generic YtGeneric labels', () => {
    assert.equal(
      resolveSnapshotSuiteLabel('YtGeneric', 'yt 4.4.0 (flash_hdf5)'),
      'yt 4.4.0 (flash_hdf5)',
    );
    assert.equal(
      resolveSnapshotSuiteLabel('amr-yt', 'yt 4.4.0 (gadget_binary)'),
      'yt 4.4.0 (gadget_binary)',
    );
    assert.equal(
      resolveSnapshotSuiteLabel('YtGeneric', undefined),
      'Read via yt',
    );
  });

  it('keeps specific native code labels when already known', () => {
    assert.equal(
      resolveSnapshotSuiteLabel('ArepoTng', undefined),
      'AREPO / TNG',
    );
    assert.equal(
      resolveSnapshotSuiteLabel('Ramses', 'yt 4.4.0 (ramses)'),
      'RAMSES AMR',
    );
  });
});
