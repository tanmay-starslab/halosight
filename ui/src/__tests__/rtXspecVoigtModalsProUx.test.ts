import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { SkirtToolkitModal } from '../components/SkirtToolkitModal';
import { ThorToolkitModal } from '../components/ThorToolkitModal';
import { VoigtfitToolkitModal } from '../components/VoigtfitToolkitModal';
import { XspecToolkitModal } from '../components/XspecToolkitModal';
import { itSharedSkeletonCss, itToolkitModalProUx } from '../test/toolkitModalProUx';

describe('Radiative-Transfer, X-ray & Voigt Toolkit Modals Pro-Studio UX (mounted)', () => {
  itToolkitModalProUx({
    name: 'SkirtToolkitModal',
    create: () => new SkirtToolkitModal(),
    runPath: '/api/toolkits/skirt/run',
    skeletonLabels: [
      'Loading SKIRT and RADMC-3D radiative transfer KPIs',
      'Loading SKIRT .ski and RADMC-3D export preview',
    ],
    canvases: 5,
    tabs: 3,
    pointerSelectors: ['.skirt-btn', '.skirt-select', '.icon-btn'],
    lightSelector: '.skirt-card',
    errorTexts: ['SKIRT / RADMC-3D preview unavailable.'],
  });

  itToolkitModalProUx({
    name: 'ThorToolkitModal',
    create: () => new ThorToolkitModal(),
    runPath: '/api/toolkits/thor/run',
    skeletonLabels: [
      'Loading THOR Voronoi MCRT escape and scattering KPIs',
      'Loading THOR scattering and Voronoi shell diagnostics',
    ],
    canvases: 2,
    tabs: 3,
    pointerSelectors: ['.thor-btn', '.thor-select', '.thor-range', '.thor-preset-btn'],
    errorSelector: '[data-thor-error]',
    lightSelector: '.thor-shell',
    errorTexts: ['THOR Voronoi MCRT diagnostics unavailable.'],
  });

  itToolkitModalProUx({
    name: 'XspecToolkitModal',
    create: () => new XspecToolkitModal(),
    runPath: '/api/toolkits/xspec/run',
    skeletonLabels: [
      'Loading XSPEC X-ray spectral fit statistics and fluxes',
      'Loading XSPEC and Sherpa spectral fitting script',
    ],
    canvases: 1,
    tabs: 3,
    pointerSelectors: ['.xspec-btn', '.xspec-close-btn', '#xspec-preset'],
    lightSelector: '.xspec-card',
    errorTexts: ['XSPEC / Sherpa script unavailable.'],
  });

  itToolkitModalProUx({
    name: 'VoigtfitToolkitModal',
    create: () => new VoigtfitToolkitModal(),
    runPath: '/api/toolkits/voigtfit/run',
    skeletonLabels: [
      'Loading VoigtFit transition velocity profiles',
      'Loading VoigtFit tied-component parameters',
      'Loading VoigtFit LaTeX and Python export deck',
    ],
    canvases: 1,
    tabs: 4,
    pointerSelectors: ['.vf-tk-btn', '.vf-tk-select', '.vf-tk-line-chip'],
    errorSelector: '.vf-tk-error',
    lightSelector: '.vf-tk-btn',
    errorTexts: ['VoigtFit component table unavailable.', 'VoigtFit export unavailable.'],
  });

  it('VoigtfitToolkitModal: result-only line pills keep the pointer cursor hook (residual source check)', () => {
    // Line pills render only from a fit result; there is no VoigtFit /run fixture to mount one.
    const src = readFileSync(resolve(process.cwd(), 'src/components/VoigtfitToolkitModal.ts'), 'utf8');
    assert.match(src, /class="vf-tk-line-pill" data-cursor="pointer"/);
  });

  itSharedSkeletonCss('Loading SKIRT and RADMC-3D radiative transfer KPIs');
});
