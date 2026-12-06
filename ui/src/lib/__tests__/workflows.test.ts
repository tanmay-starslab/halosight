import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  buildWorkflowShareUrl,
  exportWorkflowPython,
  exportWorkflowToPython,
  getWorkflowById,
  parseWorkflowUrlParams,
  SCIENCE_WORKFLOWS,
  SUPPORTED_WORKFLOW_ACTION_IDS,
  WORKFLOW_CATEGORIES,
  WORKFLOW_STORAGE_KEY,
  WorkflowEngine,
} from '../../state/workflowEngine';
import { setupDom } from '../../test/domHarness';

const FORBIDDEN_MIDDLE_DOTS = /[\u00b7\u2022]/;
const RAW_LATEX_DOLLAR_RE = /\$[^$\n]+\$/;
const VALID_SCALES = new Set(['ISM', 'CGM', 'ICM', 'IGM']);

const EXPECTED_WORKFLOW_IDS = [
  'cgm-absorber-paper',
  'sim-onboarding-lod',
  'dm-dynamics-chemevo',
  'highz-igm-eor-frb',
  'cluster-agn-gw',
  'gmc-mhd-outflows',
  'star-to-planet-cradle',
  'compact-multimessenger',
  'precision-cosmology-triad',
  'milky-way-gaia-assembly',
] as const;

describe('Guided Science Workflows v2 — 10 Scale-Ladder Pipelines & Integrity Guard', () => {
  it('contains exactly 10 unique curated workflows preserving all 6 originals plus 4 Wave 63C pipelines', () => {
    assert.equal(SCIENCE_WORKFLOWS.length, 10);
    const ids = SCIENCE_WORKFLOWS.map((w) => w.id);
    assert.equal(new Set(ids).size, 10);
    assert.deepEqual(ids, [...EXPECTED_WORKFLOW_IDS]);
  });

  it('provides non-empty titles, summaries, citations, scales, and >= 3 unique steps per workflow', () => {
    for (const wf of SCIENCE_WORKFLOWS) {
      assert.ok(wf.title.trim().length >= 8, `workflow ${wf.id} title too short`);
      assert.ok(wf.scientificGoal.trim().length >= 40, `workflow ${wf.id} summary too short`);
      assert.ok(wf.sharedContextSummary.trim().length >= 16, `workflow ${wf.id} context summary too short`);
      assert.ok(Array.isArray(wf.citations) && wf.citations.length >= 2, `workflow ${wf.id} needs >= 2 citations`);
      for (const cite of wf.citations) {
        assert.ok(cite.trim().length >= 6, `workflow ${wf.id} has empty/short citation`);
      }
      assert.ok(wf.estimatedMinutes >= 4 && wf.estimatedMinutes <= 30, `workflow ${wf.id} invalid duration`);
      assert.ok(VALID_SCALES.has(wf.targetScale), `workflow ${wf.id} invalid scale ${wf.targetScale}`);
      assert.ok(wf.steps.length >= 3, `workflow ${wf.id} has fewer than 3 steps`);

      const stepIds = new Set<string>();
      for (const step of wf.steps) {
        assert.ok(step.id.trim().length > 0);
        assert.equal(stepIds.has(step.id), false, `duplicate step id ${step.id} in ${wf.id}`);
        stepIds.add(step.id);
        assert.ok(step.title.trim().length >= 4);
        assert.ok(step.shortLabel.trim().length >= 3);
        assert.ok(step.labBadge.trim().length >= 3);
        assert.ok(step.description.trim().length >= 20);
        assert.ok(step.expectedOutput.trim().length >= 10);
        assert.ok(step.pythonSnippet.trim().length >= 20);
      }
    }
  });

  it('assigns every workflow to a valid filter category with non-zero counts summing to 10', () => {
    const categoryIds = WORKFLOW_CATEGORIES.map((c) => c.id);
    assert.deepEqual(categoryIds, [
      'all',
      'cgm-galaxies',
      'stars-planets',
      'compact-high-energy',
      'cosmology-scale',
    ]);

    const nonAllCategories = WORKFLOW_CATEGORIES.filter((c) => c.id !== 'all');
    const labelByCat = new Map(nonAllCategories.map((c) => [c.id, c.label]));
    let totalCount = 0;

    for (const cat of nonAllCategories) {
      const members = SCIENCE_WORKFLOWS.filter((w) => w.category === cat.id);
      assert.ok(members.length >= 2, `category ${cat.id} should contain >= 2 workflows, got ${members.length}`);
      totalCount += members.length;
    }
    assert.equal(totalCount, 10);

    for (const wf of SCIENCE_WORKFLOWS) {
      assert.equal(
        wf.categoryLabel,
        labelByCat.get(wf.category),
        `workflow ${wf.id} categoryLabel '${wf.categoryLabel}' does not match WORKFLOW_CATEGORIES`,
      );
    }
  });

  it('verifies every step actionId is registered in SUPPORTED_WORKFLOW_ACTION_IDS and handled in ui/src/main.ts', () => {
    const supportedSet = new Set<string>(SUPPORTED_WORKFLOW_ACTION_IDS);
    const mainTsPath = resolve(process.cwd(), 'src', 'main.ts');
    const mainTsSource = readFileSync(mainTsPath, 'utf-8');
    const execStart = mainTsSource.indexOf('const executeWorkflowStepAction');
    assert.ok(execStart >= 0, 'executeWorkflowStepAction not found in ui/src/main.ts');
    const execEnd = mainTsSource.indexOf('const launchWorkflowStep', execStart);
    assert.ok(execEnd > execStart, 'could not isolate executeWorkflowStepAction body in ui/src/main.ts');
    const execBody = mainTsSource.slice(execStart, execEnd);

    for (const wf of SCIENCE_WORKFLOWS) {
      for (const step of wf.steps) {
        assert.ok(
          supportedSet.has(step.actionId),
          `workflow ${wf.id} step ${step.id} uses unsupported actionId '${step.actionId}'`,
        );
        const caseToken = `case '${step.actionId}':`;
        assert.ok(
          execBody.includes(caseToken),
          `ui/src/main.ts executeWorkflowStepAction is missing ${caseToken} for ${wf.id}/${step.id}`,
        );
      }
    }
  });

  it('contains zero middle dots (U+00B7, U+2022) and zero literal LaTeX $...$ in all workflow copy', () => {
    for (const wf of SCIENCE_WORKFLOWS) {
      const workflowStrings: Array<[string, string]> = [
        ['title', wf.title],
        ['categoryLabel', wf.categoryLabel],
        ['scientificGoal', wf.scientificGoal],
        ['sharedContextSummary', wf.sharedContextSummary],
        ...wf.citations.map((c, idx): [string, string] => [`citations[${idx}]`, c]),
      ];

      for (const [field, value] of workflowStrings) {
        assert.equal(
          FORBIDDEN_MIDDLE_DOTS.test(value),
          false,
          `forbidden middle dot/bullet in ${wf.id}.${field}: ${value}`,
        );
        assert.equal(
          RAW_LATEX_DOLLAR_RE.test(value),
          false,
          `literal LaTeX $...$ found in ${wf.id}.${field}: ${value}`,
        );
      }

      for (const step of wf.steps) {
        const stepStrings: Array<[string, string]> = [
          ['title', step.title],
          ['shortLabel', step.shortLabel],
          ['labBadge', step.labBadge],
          ['description', step.description],
          ['expectedOutput', step.expectedOutput],
        ];
        for (const [field, value] of stepStrings) {
          assert.equal(
            FORBIDDEN_MIDDLE_DOTS.test(value),
            false,
            `forbidden middle dot/bullet in ${wf.id}.${step.id}.${field}: ${value}`,
          );
          assert.equal(
            RAW_LATEX_DOLLAR_RE.test(value),
            false,
            `literal LaTeX $...$ found in ${wf.id}.${step.id}.${field}: ${value}`,
          );
        }
      }
    }
  });

  it('exports valid reproducible cgs_client Python pipeline scripts for all 10 workflows', () => {
    assert.equal(exportWorkflowToPython, exportWorkflowPython);

    for (const wf of SCIENCE_WORKFLOWS) {
      const py = exportWorkflowToPython(wf.id, {
        objectId: 'tng50-488530',
        objectName: 'TNG50-1 #488530',
        scale: wf.targetScale,
        suite: 'IllustrisTNG',
        redshift: 0.25,
        bKpc: 55.0,
        activeField: 'OVI',
        apiBase: 'http://127.0.0.1:8795',
      });

      assert.ok(py.startsWith('#!/usr/bin/env python3\n'));
      assert.ok(py.includes('from cgs_client import CgsClient'));
      assert.ok(py.includes('with CgsClient(base_url=API_BASE) as client:'));
      assert.equal(py.includes('StudioClient'), false, `${wf.id} must not reference non-existent StudioClient`);
      assert.equal(py.includes('client.get('), false, `${wf.id} must not call non-existent client.get()`);
      assert.equal(py.includes('client.post('), false, `${wf.id} must not call non-existent client.post()`);
      assert.ok(py.includes(`Workflow  : ${wf.title} (${wf.id})`));
      assert.ok(py.includes(`References: ${wf.citations.join('; ')}`));
      assert.ok(py.includes(`def run_workflow() -> None:`));
      assert.ok(py.includes(`if __name__ == "__main__":`));
      assert.equal(py.includes('undefined'), false, `exported Python for ${wf.id} leaked 'undefined'`);
      assert.equal(py.includes('NaN'), false, `exported Python for ${wf.id} leaked 'NaN'`);

      wf.steps.forEach((step, idx) => {
        assert.ok(
          py.includes(`Step ${idx + 1}/${wf.steps.length}: ${step.title}`),
          `exported Python for ${wf.id} missing header for step ${step.id}`,
        );
      });
    }
  });

  it('validates exported Python syntax, real CgsClient signatures, cgs-server routes, and /docs SDK snippet', () => {
    const repoRoot = resolve(process.cwd(), '..');
    const serverDir = resolve(repoRoot, 'crates', 'cgs-server', 'src');
    const serverRoutes = new Set<string>();
    for (const file of readdirSync(serverDir)) {
      if (!file.endsWith('.rs')) continue;
      const src = readFileSync(resolve(serverDir, file), 'utf8');
      for (const m of src.matchAll(/"(\/api\/[a-zA-Z0-9/_:{}-]+)"/g)) {
        serverRoutes.add(m[1]);
      }
    }

    const scripts = SCIENCE_WORKFLOWS.map((wf) => ({
      id: wf.id,
      code: exportWorkflowPython(wf.id, {
        objectId: 'tng50-488530',
        objectName: 'TNG50-1 #488530',
        scale: wf.targetScale,
        suite: 'IllustrisTNG',
        redshift: 0.25,
        bKpc: 55.0,
        activeField: 'OVI',
        apiBase: 'http://127.0.0.1:8795',
      }),
    }));

    for (const { id, code } of scripts) {
      const apiRoutes = Array.from(code.matchAll(/api_(?:get|post)\(\s*"([^"]+)"/g), (m) => m[1]);
      for (const route of apiRoutes) {
        assert.ok(
          serverRoutes.has(route),
          `workflow ${id} references unknown cgs-server route '${route}'`,
        );
      }
    }

    const pyCheck = `
import ast, inspect, json, sys
from cgs_client import CgsClient

payload = json.loads(sys.stdin.read())
client_methods = {name for name, _ in inspect.getmembers(CgsClient, predicate=callable)}

for item in payload:
    wf_id = item["id"]
    tree = ast.parse(item["code"], filename=f"{wf_id}.py")
    for node in ast.walk(tree):
        if isinstance(node, ast.ImportFrom) and node.module == "cgs_client":
            for alias in node.names:
                assert alias.name == "CgsClient", f"{wf_id}: unexpected import {alias.name}"
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute):
            if isinstance(node.func.value, ast.Name) and node.func.value.id == "client":
                method = node.func.attr
                assert method in client_methods, f"{wf_id}: missing CgsClient.{method}"
                sig = inspect.signature(getattr(CgsClient, method))
                params = sig.parameters
                has_varkw = any(p.kind == inspect.Parameter.VAR_KEYWORD for p in params.values())
                if not has_varkw:
                    for kw in node.keywords:
                        if kw.arg is not None:
                            assert kw.arg in params, f"{wf_id}: CgsClient.{method} has no kwarg {kw.arg}"
`;
    execFileSync('python3', ['-c', pyCheck], {
      cwd: repoRoot,
      env: { ...process.env, PYTHONPATH: resolve(repoRoot, 'python', 'cgs_client') },
      input: JSON.stringify(scripts),
      encoding: 'utf8',
    });

    const docsHtml = readFileSync(resolve(repoRoot, 'docs-site', 'index.html'), 'utf8');
    assert.ok(docsHtml.includes('cgs.toolkit_run("voigtfit"'));
    assert.ok(docsHtml.includes('cgs.embed(height=640)'));
    assert.equal(docsHtml.includes('run_toolkit('), false);
    assert.equal(docsHtml.includes('jupyter_widget('), false);

    // Parse the Python SDK snippet in docs-site/index.html and validate CgsClient + VoigtFit payload
    const pySnippetMatch = docsHtml.match(
      /<div class="code-block" data-lang="python">\s*<pre><code>([\s\S]*?)<\/code><\/pre>/,
    );
    assert.ok(pySnippetMatch, 'docs-site/index.html must include Python SDK code block');
    const docsSnippetCheck = `
import ast, inspect, json, re, sys
from pathlib import Path
from cgs_client import CgsClient

snippet = sys.stdin.read()
tree = ast.parse(snippet, filename="docs-site-sdk.py")
client_methods = {name for name, _ in inspect.getmembers(CgsClient, predicate=callable)}
voigtfit_rs = (Path("crates/cgs-core/src/voigtfit_toolkit.rs")).read_text(encoding="utf-8")
preset_block = re.search(r'VOIGTFIT_PRESET_IDS:\\s*&\\[&str\\]\\s*=\\s*&\\[(.*?)\\];', voigtfit_rs, re.S)
assert preset_block is not None, "VOIGTFIT_PRESET_IDS not found"
valid_presets = set(re.findall(r'"([^"]+)"', preset_block.group(1)))
raw_struct = re.search(r'struct RawVoigtfitToolkitRequest\\s*\\{(.*?)\\}', voigtfit_rs, re.S)
assert raw_struct is not None, "RawVoigtfitToolkitRequest not found"
valid_fields = set(re.findall(r'^\\s*([a-z0-9_]+):', raw_struct.group(1), re.M))

found_voigtfit = False
for node in ast.walk(tree):
    if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute):
        if isinstance(node.func.value, ast.Name) and node.func.value.id == "cgs":
            method = node.func.attr
            assert method in client_methods, f"docs-site missing CgsClient.{method}"
            if method == "toolkit_run" and len(node.args) >= 2:
                slug = ast.literal_eval(node.args[0])
                payload = ast.literal_eval(node.args[1])
                if slug == "voigtfit":
                    found_voigtfit = True
                    assert isinstance(payload, dict)
                    for k in payload:
                        assert k in valid_fields, f"invalid Voigtfit field '{k}' (expected {sorted(valid_fields)})"
                    assert payload.get("preset_id") in valid_presets, (
                        f"invalid Voigtfit preset_id {payload.get('preset_id')!r}; valid={sorted(valid_presets)}"
                    )
assert found_voigtfit, "docs-site Python snippet must call cgs.toolkit_run('voigtfit', ...)"
`;
    execFileSync('python3', ['-c', docsSnippetCheck], {
      cwd: repoRoot,
      env: { ...process.env, PYTHONPATH: resolve(repoRoot, 'python', 'cgs_client') },
      input: pySnippetMatch[1],
      encoding: 'utf8',
    });
  });

  it('defaults exported Python apiBase to 8790 (never 8795) and matches Rust request/response struct fields across all endpoints', () => {
    const defaultPy = exportWorkflowPython('cgm-absorber-paper');
    assert.ok(defaultPy.includes('API_BASE = "http://127.0.0.1:8790"'));
    assert.equal(defaultPy.includes('8795'), false);

    const repoRoot = resolve(process.cwd(), '..');
    const mainSrc = readFileSync(resolve(process.cwd(), 'src', 'main.ts'), 'utf8');
    assert.equal(mainSrc.includes('8795'), false, 'main.ts must not reference stale port 8795');

    // Verify every api_post/api_get request payload key and response .get(...) key against Rust struct definitions
    const endpointSchemas: Record<
      string,
      { reqStruct?: { file: string; name: string }; respStructs: Array<{ file: string; name: string }> }
    > = {
      '/api/spectra/blind-find': {
        reqStruct: { file: 'crates/cgs-core/src/blind_finder.rs', name: 'BlindFindRequest' },
        respStructs: [
          { file: 'crates/cgs-core/src/blind_finder.rs', name: 'BlindFindResult' },
          { file: 'crates/cgs-core/src/blind_finder.rs', name: 'AutoDeblendResult' },
        ],
      },
      '/api/bayesian/infer': {
        reqStruct: { file: 'crates/cgs-core/src/bayesian_absorber.rs', name: 'BayesianInferRequest' },
        respStructs: [{ file: 'crates/cgs-core/src/bayesian_absorber.rs', name: 'BayesianInferResult' }],
      },
      '/api/vo/votable': {
        reqStruct: { file: 'crates/cgs-server/src/vo_api.rs', name: 'VotableExportRequest' },
        respStructs: [{ file: 'crates/cgs-server/src/vo_api.rs', name: 'VotableJsonResponse' }],
      },
      '/api/import/formats': {
        respStructs: [{ file: 'crates/cgs-core/src/universal_import.rs', name: 'ImportFormatsCatalog' }],
      },
      '/api/volume/svo-manifest': {
        reqStruct: { file: 'crates/cgs-server/src/svo_api.rs', name: 'SvoManifestRequest' },
        respStructs: [{ file: 'crates/cgs-server/src/svo_api.rs', name: 'SvoManifestResponse' }],
      },
      '/api/perf/telemetry': {
        respStructs: [{ file: 'crates/cgs-server/src/perf_api.rs', name: 'PerfTelemetryResponse' }],
      },
      '/api/dm-halos/analyze': {
        reqStruct: { file: 'crates/cgs-server/src/dm_halos_api.rs', name: 'DmHaloApiRequest' },
        respStructs: [
          { file: 'crates/cgs-server/src/dm_halos_api.rs', name: 'DmHaloApiResponse' },
          { file: 'crates/cgs-core/src/dm_halos.rs', name: 'DmHaloAnalysisResult' },
        ],
      },
      '/api/substructure/analyze': {
        reqStruct: { file: 'crates/cgs-server/src/substructure_api.rs', name: 'SubstructureApiRequest' },
        respStructs: [
          { file: 'crates/cgs-core/src/substructure.rs', name: 'SubstructureAnalysisResult' },
          { file: 'crates/cgs-core/src/substructure.rs', name: 'PlaneOfSatellitesResult' },
        ],
      },
      '/api/chem/evolve': {
        reqStruct: { file: 'crates/cgs-core/src/chem_evo.rs', name: 'ChemEvoRequest' },
        respStructs: [
          { file: 'crates/cgs-core/src/chem_evo.rs', name: 'ChemEvoResult' },
          { file: 'crates/cgs-core/src/chem_evo.rs', name: 'MetalBudgetResult' },
        ],
      },
      '/api/igm/lya-p1d': {
        reqStruct: { file: 'crates/cgs-server/src/igm_eor_api.rs', name: 'LyaP1dApiRequest' },
        respStructs: [{ file: 'crates/cgs-core/src/igm_eor.rs', name: 'LyaForestResult' }],
      },
      '/api/lya-mcrt/run-shell': {
        reqStruct: { file: 'crates/cgs-core/src/lya_mcrt.rs', name: 'LyaShellRequest' },
        respStructs: [{ file: 'crates/cgs-core/src/lya_mcrt.rs', name: 'LyaMcrtResult' }],
      },
      '/api/frb/macquart': {
        reqStruct: { file: 'crates/cgs-core/src/frb_tomography.rs', name: 'MacquartRequest' },
        respStructs: [{ file: 'crates/cgs-core/src/frb_tomography.rs', name: 'MacquartAnalysisResult' }],
      },
      '/api/xrism/spectrum': {
        respStructs: [{ file: 'crates/cgs-core/src/xrism_sz.rs', name: 'XrismSpectrumResult' }],
      },
      '/api/agn/reverberation': {
        reqStruct: { file: 'crates/cgs-server/src/agn_smbh_api.rs', name: 'AgnReverberationApiRequest' },
        respStructs: [{ file: 'crates/cgs-core/src/agn_smbh.rs', name: 'ReverberationResult' }],
      },
      '/api/gw/analyze': {
        reqStruct: { file: 'crates/cgs-server/src/gw_smbh_api.rs', name: 'GwAnalyzeApiRequest' },
        respStructs: [{ file: 'crates/cgs-core/src/gw_smbh.rs', name: 'GwSmbhAnalysisResult' }],
      },
      '/api/starforge/analyze': {
        reqStruct: { file: 'crates/cgs-core/src/starforge_gmc.rs', name: 'StarforgeAnalyzeRequest' },
        respStructs: [{ file: 'crates/cgs-core/src/starforge_gmc.rs', name: 'StarforgeAnalyzeResult' }],
      },
      '/api/mhd/analyze': {
        respStructs: [
          { file: 'crates/cgs-core/src/mhd_topology.rs', name: 'MhdAnalysisResult' },
          { file: 'crates/cgs-core/src/mhd_topology.rs', name: 'TurbulenceResult' },
        ],
      },
      '/api/outflows/analyze': {
        respStructs: [
          { file: 'crates/cgs-core/src/outflows.rs', name: 'OutflowsAnalysisResult' },
          { file: 'crates/cgs-core/src/outflows.rs', name: 'LoadingProfileResult' },
        ],
      },
      '/api/proto-disk/synthesize': {
        reqStruct: { file: 'crates/cgs-server/src/proto_disk_api.rs', name: 'ProtoDiskApiRequest' },
        respStructs: [{ file: 'crates/cgs-core/src/proto_disk.rs', name: 'ProtoDiskResult' }],
      },
      '/api/exoplanet/analyze': {
        reqStruct: { file: 'crates/cgs-server/src/exoplanet_api.rs', name: 'ExoplanetApiRequest' },
        respStructs: [{ file: 'crates/cgs-core/src/exoplanet_spec.rs', name: 'ExoplanetSpecResult' }],
      },
      '/api/project/templates': {
        respStructs: [{ file: 'crates/cgs-server/src/project_api.rs', name: 'ProjectTemplatesApiResponse' }],
      },
      '/api/neutron-star/analyze': {
        reqStruct: { file: 'crates/cgs-server/src/neutron_star_api.rs', name: 'NeutronStarApiRequest' },
        respStructs: [{ file: 'crates/cgs-core/src/neutron_star.rs', name: 'NeutronStarResult' }],
      },
      '/api/transients/lightcurve': {
        reqStruct: { file: 'crates/cgs-server/src/transients_api.rs', name: 'TransientsLightcurveApiRequest' },
        respStructs: [{ file: 'crates/cgs-core/src/transients.rs', name: 'TransientLightcurveResult' }],
      },
      '/api/xray-binary/analyze': {
        reqStruct: { file: 'crates/cgs-server/src/xray_binary_api.rs', name: 'XrayBinaryApiRequest' },
        respStructs: [{ file: 'crates/cgs-core/src/xray_binary.rs', name: 'XrayBinaryResult' }],
      },
      '/api/cmb/analyze': {
        reqStruct: { file: 'crates/cgs-server/src/cmb_api.rs', name: 'CmbAnalyzeApiRequest' },
        respStructs: [
          { file: 'crates/cgs-core/src/cmb_spectra.rs', name: 'CmbSpectraResult' },
          { file: 'crates/cgs-core/src/cmb_spectra.rs', name: 'CmbAcousticGeometry' },
        ],
      },
      '/api/reionization/analyze': {
        reqStruct: { file: 'crates/cgs-server/src/reionization_api.rs', name: 'ReionizationApiRequest' },
        respStructs: [{ file: 'crates/cgs-core/src/reionization.rs', name: 'ReionizationResult' }],
      },
      '/api/lss/analyze': {
        reqStruct: { file: 'crates/cgs-server/src/lss_bao_api.rs', name: 'LssAnalyzeApiRequest' },
        respStructs: [{ file: 'crates/cgs-core/src/lss_bao.rs', name: 'LssBaoResult' }],
      },
      '/api/cosmo-evo/analyze': {
        reqStruct: { file: 'crates/cgs-server/src/cosmo_evo_api.rs', name: 'CosmoEvoApiRequest' },
        respStructs: [{ file: 'crates/cgs-core/src/cosmo_evolution.rs', name: 'CosmoEvoResult' }],
      },
      '/api/galactic-dynamics/integrate': {
        reqStruct: { file: 'crates/cgs-server/src/galactic_dynamics_api.rs', name: 'GalacticDynamicsApiRequest' },
        respStructs: [
          { file: 'crates/cgs-core/src/galactic_dynamics.rs', name: 'GalacticDynamicsResult' },
          { file: 'crates/cgs-core/src/galactic_dynamics.rs', name: 'OrbitDiagnostics' },
        ],
      },
      '/api/stellar-evo/analyze': {
        reqStruct: { file: 'crates/cgs-server/src/stellar_evo_api.rs', name: 'StellarEvoApiRequest' },
        respStructs: [{ file: 'crates/cgs-core/src/stellar_evo.rs', name: 'StellarEvoResult' }],
      },
    };

    const extractStructFields = (relFile: string, structName: string): Set<string> => {
      const text = readFileSync(resolve(repoRoot, relFile), 'utf8');
      const m = new RegExp(`pub\\s+struct\\s+${structName}\\s*\\{([\\s\\S]*?)\\n\\}`, 'm').exec(text);
      assert.ok(m, `Rust struct ${structName} not found in ${relFile}`);
      const fields = new Set<string>();
      for (const fm of m[1].matchAll(/pub\s+([a-zA-Z0-9_]+)\s*:/g)) {
        fields.add(fm[1]);
      }
      return fields;
    };

    const inspectPy = `
import ast, json, sys
snippets = json.loads(sys.stdin.read())
out = []
for item in snippets:
    tree = ast.parse(item["code"])
    var_route = {}
    calls = []
    gets = []
    for node in tree.body:
        if isinstance(node, ast.Assign) and isinstance(node.value, ast.Call) and isinstance(node.value.func, ast.Name):
            fn = node.value.func.id
            if fn in ("api_post", "api_get") and node.value.args and isinstance(node.value.args[0], ast.Constant):
                route = node.value.args[0].value
                req_keys = []
                if fn == "api_post" and len(node.value.args) > 1 and isinstance(node.value.args[1], ast.Dict):
                    for k in node.value.args[1].keys:
                        if isinstance(k, ast.Constant) and isinstance(k.value, str):
                            req_keys.append(k.value)
                for tgt in node.targets:
                    if isinstance(tgt, ast.Name):
                        var_route[tgt.id] = route
                calls.append({"route": route, "req_keys": req_keys})
    for node in ast.walk(tree):
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) and node.func.attr == "get":
            if node.args and isinstance(node.args[0], ast.Constant) and isinstance(node.args[0].value, str):
                # Find root variable name if chained like x.get("a", {}).get("b")
                cur = node.func.value
                while isinstance(cur, ast.Call) and isinstance(cur.func, ast.Attribute):
                    cur = cur.func.value
                if isinstance(cur, ast.Name) and cur.id in var_route:
                    gets.append({"route": var_route[cur.id], "key": node.args[0].value})
    out.append({"id": item["id"], "calls": calls, "gets": gets})
print(json.dumps(out))
`;
    const snippets = SCIENCE_WORKFLOWS.flatMap((wf) =>
      wf.steps.map((s) => ({ id: `${wf.id}/${s.id}`, code: s.pythonSnippet })),
    );
    const parsedRaw = execFileSync('python3', ['-c', inspectPy], {
      cwd: repoRoot,
      input: JSON.stringify(snippets),
      encoding: 'utf8',
    });
    const parsed = JSON.parse(parsedRaw) as Array<{
      id: string;
      calls: Array<{ route: string; req_keys: string[] }>;
      gets: Array<{ route: string; key: string }>;
    }>;

    for (const item of parsed) {
      for (const call of item.calls) {
        const schema = endpointSchemas[call.route];
        assert.ok(schema, `missing schema mapping in test for ${call.route} (${item.id})`);
        if (call.req_keys.length > 0) {
          assert.ok(schema.reqStruct, `missing reqStruct for ${call.route}`);
          const allowedReq = extractStructFields(schema.reqStruct.file, schema.reqStruct.name);
          for (const rk of call.req_keys) {
            assert.ok(allowedReq.has(rk), `${item.id}: request key '${rk}' not in ${schema.reqStruct.name}`);
          }
        }
      }
      for (const g of item.gets) {
        const schema = endpointSchemas[g.route];
        assert.ok(schema, `missing schema mapping in test for ${g.route} (${item.id})`);
        const allRespFields = new Set<string>();
        for (const rs of schema.respStructs) {
          for (const f of extractStructFields(rs.file, rs.name)) {
            allRespFields.add(f);
          }
        }
        assert.ok(
          allRespFields.has(g.key),
          `${item.id}: response key '${g.key}' not found in ${schema.respStructs.map((r) => r.name).join(' / ')}`,
        );
      }
    }
  });

  it('resolves deep-link ?workflow=<id> and ?workflow=<id>&step=<n> cleanly for all 10 IDs', () => {
    for (const wf of SCIENCE_WORKFLOWS) {
      const found = getWorkflowById(wf.id);
      assert.ok(found !== null, `getWorkflowById(${wf.id}) returned null`);
      assert.equal(found.id, wf.id);

      const padded = getWorkflowById(`  ${wf.id}  `);
      assert.equal(padded?.id, wf.id);

      const parsedDefault = parseWorkflowUrlParams(`?workflow=${wf.id}`, '');
      assert.deepEqual(parsedDefault, {
        workflowId: wf.id,
        stepIndex: 0,
        explicitStep: false,
      });

      const lastStepOneBased = wf.steps.length;
      const parsedLast = parseWorkflowUrlParams(`?workflow=${wf.id}&step=${lastStepOneBased}`, '');
      assert.deepEqual(parsedLast, {
        workflowId: wf.id,
        stepIndex: wf.steps.length - 1,
        explicitStep: true,
      });

      // Out-of-range step clamps to valid index
      const parsedClamped = parseWorkflowUrlParams(`?workflow=${wf.id}&step=999`, '');
      assert.equal(parsedClamped?.stepIndex, wf.steps.length - 1);

      const shareUrl = buildWorkflowShareUrl(wf.id, 1);
      assert.ok(shareUrl.includes(`workflow=${wf.id}`));
      assert.ok(shareUrl.includes('step=2'));
    }

    assert.equal(getWorkflowById('nonexistent-workflow-id'), null);
    assert.equal(parseWorkflowUrlParams('?workflow=does-not-exist&step=1', ''), null);
  });

  it('supports hash-based deep-link fallback and rejects empty queries', () => {
    const hashParsed = parseWorkflowUrlParams('', '#workflow=milky-way-gaia-assembly&step=3');
    assert.deepEqual(hashParsed, {
      workflowId: 'milky-way-gaia-assembly',
      stepIndex: 2,
      explicitStep: true,
    });
    assert.equal(parseWorkflowUrlParams('', ''), null);
  });

  it('manages step progression, completion, reset, and close across new Wave 63C workflows', () => {
    const engine = new WorkflowEngine();
    const wf = engine.startWorkflow('precision-cosmology-triad', 0);
    assert.ok(wf !== null);
    assert.equal(engine.getActiveWorkflow()?.id, 'precision-cosmology-triad');
    assert.equal(engine.getCurrentStep()?.actionId, 'cmbSpectra');

    const r1 = engine.markCurrentDoneAndNext();
    assert.equal(r1.completedWorkflow, false);
    assert.equal(r1.nextStepIndex, 1);
    assert.equal(r1.nextStep?.actionId, 'reionization');

    const r2 = engine.markCurrentDoneAndNext();
    assert.equal(r2.nextStep?.actionId, 'lssBao');

    const r3 = engine.markCurrentDoneAndNext();
    assert.equal(r3.nextStep?.actionId, 'frbTomography');

    const r4 = engine.markCurrentDoneAndNext();
    assert.equal(r4.completedWorkflow, true);
    assert.equal(r4.nextStep, null);
    assert.equal(engine.getCompletedCount('precision-cosmology-triad'), 4);

    engine.resetWorkflowProgress('precision-cosmology-triad');
    assert.equal(engine.getCompletedCount('precision-cosmology-triad'), 0);
    assert.equal(engine.getState().currentStepIndex, 0);

    engine.closeActiveWorkflow();
    assert.equal(engine.getActiveWorkflow(), null);
  });

  it('uses HaloSight branding in exported Python workflow scripts and snippets', () => {
    const script = exportWorkflowPython('milky-way-gaia-assembly');
    assert.ok(script.includes('HaloSight -- Guided Science Workflow Pipeline'));
    assert.ok(script.includes('HaloSight status ='));
    assert.equal(script.includes('Cosmic Gas Studio'), false);
  });

  it('covers all 4 HaloSight scales and key Wave 62A/62B/61A/61B labs across the 10 workflows', () => {
    const scalesCovered = new Set(SCIENCE_WORKFLOWS.map((w) => w.targetScale));
    for (const requiredScale of ['ISM', 'CGM', 'ICM', 'IGM'] as const) {
      assert.ok(scalesCovered.has(requiredScale), `missing scale ${requiredScale} in SCIENCE_WORKFLOWS`);
    }

    const allActions = new Set(SCIENCE_WORKFLOWS.flatMap((w) => w.steps.map((s) => s.actionId)));
    for (const requiredAction of [
      'starforgeGmc',
      'protoDisk',
      'exoplanetSpec',
      'projectBundle',
      'neutronStar',
      'transients',
      'xrayBinary',
      'gwSmbh',
      'cmbSpectra',
      'reionization',
      'lssBao',
      'frbTomography',
      'cosmoEvo',
      'galacticDynamics',
      'stellarEvo',
      'scaleLadder',
    ] as const) {
      assert.ok(allActions.has(requiredAction), `expected action '${requiredAction}' to be covered by a workflow`);
    }
  });

  it('preserves saved step progress on ?workflow=<id> without &step=, supports #workflow= deep-links, and preserves history.state', () => {
    const ctx = setupDom({ url: 'http://127.0.0.1:8790/?workflow=cgm-absorber-paper' });
    try {
      const historyState = { customScroll: 42 };
      let replacedState: unknown = Symbol('unset');
      ctx.window.history.replaceState = ((state: unknown, _title: string, url?: string | URL | null) => {
        replacedState = state;
        if (typeof url === 'string') {
          ctx.window.location.href = url;
        }
      }) as History['replaceState'];
      Object.defineProperty(ctx.window.history, 'state', {
        configurable: true,
        get: () => historyState,
      });

      // 1. Persisted active workflow at stepIndex 2 must be preserved when &step= is omitted
      ctx.window.localStorage.setItem(
        WORKFLOW_STORAGE_KEY,
        JSON.stringify({
          activeWorkflowId: 'cgm-absorber-paper',
          currentStepIndex: 2,
          completedStepsByWorkflow: { 'cgm-absorber-paper': ['cast-spectra'] },
          updatedAt: Date.now(),
        }),
      );
      const engine = new WorkflowEngine();
      const resumed = engine.applyUrlDeepLink('?workflow=cgm-absorber-paper', '');
      assert.ok(resumed);
      assert.equal(resumed.explicitStep, false);
      assert.equal(resumed.stepIndex, 2);
      assert.equal(engine.getState().currentStepIndex, 2);
      assert.deepEqual(replacedState, historyState, 'syncWorkflowUrl must preserve window.history.state');

      // 2. When workflow is not currently active, ?workflow=<id> without &step= resumes at first incomplete step
      engine.closeActiveWorkflow();
      const fromCompleted = engine.applyUrlDeepLink('?workflow=cgm-absorber-paper', '');
      assert.ok(fromCompleted);
      assert.equal(fromCompleted.explicitStep, false);
      assert.equal(fromCompleted.stepIndex, 1);

      // 3. Explicit &step= overrides saved step index, and #workflow= hash deep-links work
      const explicitHash = engine.applyUrlDeepLink('', '#workflow=highz-igm-eor-frb&step=2');
      assert.ok(explicitHash);
      assert.equal(explicitHash.workflow.id, 'highz-igm-eor-frb');
      assert.equal(explicitHash.explicitStep, true);
      assert.equal(explicitHash.stepIndex, 1);
      assert.equal(engine.getState().currentStepIndex, 1);
    } finally {
      ctx.teardown();
    }
  });

  it('hydrates both ?workflow=/#workflow= deep-links and persisted cgs.activeWorkflow stepper on boot in main.ts', () => {
    const mainSrc = readFileSync(resolve(process.cwd(), 'src', 'main.ts'), 'utf8');
    assert.match(mainSrc, /hasWfParam\(window\.location\.search\)\s*\|\|\s*hasWfParam\(window\.location\.hash\)/);
    assert.match(mainSrc, /localStorage\.getItem\('cgs\.activeWorkflow'\)/);
    assert.match(mainSrc, /ensureWorkflowStepperMounted\(\)/);
  });
});
