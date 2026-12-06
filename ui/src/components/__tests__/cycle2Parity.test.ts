import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { BUILTIN_TOOLKIT_IDS, TOOLKIT_ID_ALIASES } from '../../lib/toolkitIds';
import {
  FLAGSHIP_TOOLKIT_SPECS,
  getToolkitById,
  normalizeToolkitId,
} from '../../lib/toolkitRegistry';
import { buildToolkitUrl, parseToolkitFromSearch } from '../../state/workspaceRouter';

function readUi(relPath: string): string {
  return readFileSync(resolve(process.cwd(), 'src', relPath), 'utf8');
}

describe('Cycle 2 GUI / CLI / MCP parity invariants (#2009)', () => {
  it('routes VoigtfitToolkitModal FITS uploads to POST /api/voigt/parse-spectrum instead of nonexistent /api/voigt/import', () => {
    const src = readUi('components/VoigtfitToolkitModal.ts');
    assert.ok(
      src.includes('/api/voigt/parse-spectrum'),
      'VoigtfitToolkitModal must post FITS uploads to /api/voigt/parse-spectrum',
    );
    assert.equal(
      src.includes('/api/voigt/import'),
      false,
      'VoigtfitToolkitModal must not reference nonexistent /api/voigt/import',
    );
  });

  it('aligns modal envGroup with envs.rs TOOLKIT_GROUPS', () => {
    const nullEnvCases: Array<{ file: string; forbiddenGroup: string }> = [
      { file: 'components/CloudyToolkitModal.ts', forbiddenGroup: 'cgm' },
      { file: 'components/RascasToolkitModal.ts', forbiddenGroup: 'cgm' },
    ];
    for (const c of nullEnvCases) {
      const src = readUi(c.file);
      assert.ok(
        src.includes('envGroup: null'),
        `${c.file} must set envGroup: null (matching group_for_toolkit == None in envs.rs)`,
      );
      assert.equal(
        src.includes(`envGroup: '${c.forbiddenGroup}'`),
        false,
        `${c.file} must not hardcode mismatched envGroup '${c.forbiddenGroup}'`,
      );
    }

    // GIZMO/FIRE-2 is mapped to 'cgm' in envs.rs (gizmo-analysis + halo-analysis + firestudio)
    const gizmoSrc = readUi('components/GizmoFireToolkitModal.ts');
    assert.ok(
      gizmoSrc.includes("envGroup: 'cgm'"),
      'GizmoFireToolkitModal must use envGroup: cgm matching envs.rs',
    );
    assert.equal(
      gizmoSrc.includes('envGroup: null'),
      false,
      'GizmoFireToolkitModal must not hardcode envGroup: null once cgm env owns gizmo-fire',
    );

    // ROCKSTAR is mapped to 'cgm' in envs.rs (ytree + pynbody) and routes to /api/toolkits/rockstar/upstream
    const rockstarSrc = readUi('components/RockstarToolkitModal.ts');
    assert.ok(
      rockstarSrc.includes("envGroup: 'cgm'"),
      'RockstarToolkitModal must use envGroup: cgm matching envs.rs',
    );
    assert.equal(
      rockstarSrc.includes("envGroup: 'dyn'"),
      false,
      'RockstarToolkitModal must not hardcode mismatched envGroup dyn',
    );
    assert.equal(
      rockstarSrc.includes('/api/toolkits/halotools/upstream'),
      false,
      'RockstarToolkitModal must not cross-call /api/toolkits/halotools/upstream as ROCKSTAR upstream',
    );
  });

  it('standardizes UI primary toolkit ID on canonical trident-yt while preserving trident alias', () => {
    assert.ok(BUILTIN_TOOLKIT_IDS.includes('trident-yt'));
    assert.equal(BUILTIN_TOOLKIT_IDS.includes('trident'), false);
    assert.equal(TOOLKIT_ID_ALIASES['trident'], 'trident-yt');

    const spec = FLAGSHIP_TOOLKIT_SPECS.find((s) => s.id === 'trident-yt');
    assert.ok(spec, 'FLAGSHIP_TOOLKIT_SPECS must use canonical id trident-yt');
    assert.equal(getToolkitById('trident-yt')?.id, 'trident-yt');
    assert.equal(getToolkitById('trident')?.id, 'trident-yt');
    assert.equal(normalizeToolkitId('trident-yt'), 'trident-yt');
    assert.equal(normalizeToolkitId('trident'), 'trident-yt');
    assert.equal(parseToolkitFromSearch('?toolkit=trident-yt'), 'trident-yt');
    assert.equal(parseToolkitFromSearch('?toolkit=trident'), 'trident-yt');

    const url = new URL(buildToolkitUrl('trident', 'http://127.0.0.1:19160/'));
    assert.equal(url.searchParams.get('toolkit'), 'trident-yt');

    const modalSrc = readUi('components/TridentYtToolkitModal.ts');
    assert.ok(modalSrc.includes("workspaceRouter.popOutToolkit('trident-yt')"));
    const mainSrc = readUi('main.ts');
    assert.ok(mainSrc.includes("popOutToolkit('trident-yt')"));
  });
});
