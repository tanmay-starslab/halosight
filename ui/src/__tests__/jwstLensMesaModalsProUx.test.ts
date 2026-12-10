import { describe } from 'node:test';
import { GrizliToolkitModal } from '../components/GrizliToolkitModal';
import { LenstronomyToolkitModal } from '../components/LenstronomyToolkitModal';
import { MesaToolkitModal } from '../components/MesaToolkitModal';
import { MsaexpToolkitModal } from '../components/MsaexpToolkitModal';
import { makeMockGrizliResponse } from '../test/fixtures/grizliToolkitResponse';
import { itSharedSkeletonCss, itToolkitModalProUx } from '../test/toolkitModalProUx';

describe('JWST, Lensing & Stellar Toolkit Modals Pro-Studio UX (mounted)', () => {
  itToolkitModalProUx({
    name: 'GrizliToolkitModal',
    create: () => new GrizliToolkitModal(),
    runPath: '/api/toolkits/grizli/run',
    success: () => makeMockGrizliResponse(),
    skeletonLabels: [
      'Loading grizli slitless grism redshift and contamination KPIs',
      'Loading grizli 2D grism beams, spectrum, and p(z) diagnostics',
    ],
    canvases: 1,
    tabs: 4,
    pointerSelectors: ['.hs-grizli-btn', 'select.hs-grizli-select', 'input[type="range"]'],
    errorSelector: '.hs-grizli-error',
    lightSelector: '.hs-grizli-window',
    errorTexts: ['grizli grism diagnostics unavailable.'],
  });

  itToolkitModalProUx({
    name: 'MsaexpToolkitModal',
    create: () => new MsaexpToolkitModal(),
    runPath: '/api/toolkits/msaexp/run',
    skeletonLabels: [
      'Loading msaexp JWST NIRSpec redshift and Balmer KPIs',
      'Loading msaexp nebular emission-line measurements',
    ],
    canvases: 2,
    tabs: 0,
    pointerSelectors: ['.msaexp-btn', '.msaexp-preset-btn', '.msaexp-select', 'input[type="range"]'],
    lightSelector: '.msaexp-dialog',
    errorTexts: ['msaexp emission-line table unavailable.'],
  });

  itToolkitModalProUx({
    name: 'LenstronomyToolkitModal',
    create: () => new LenstronomyToolkitModal(),
    runPath: '/api/toolkits/lenstronomy/run',
    skeletonLabels: [
      'Loading lenstronomy strong-lensing KPIs and cosmology summary',
      'Loading lenstronomy multiple-image positions and Fermat time delays',
      'Loading lenstronomy Python reproduction script',
      'Loading lenstronomy BibTeX citation',
    ],
    canvases: 1,
    tabs: 4,
    pointerSelectors: ['.lenstronomy-close', '.lenstronomy-btn', '#lens-preset', 'input[type="range"]', 'input[type="checkbox"]'],
    lightSelector: '.lenstronomy-modal',
    errorTexts: ['lenstronomy multiple-image table unavailable.', 'lenstronomy script unavailable.', 'lenstronomy BibTeX unavailable.'],
  });

  itToolkitModalProUx({
    name: 'MesaToolkitModal',
    create: () => new MesaToolkitModal(),
    runPath: '/api/toolkits/mesa/run',
    skeletonLabels: [
      'Loading MESA stellar evolution summary KPIs',
      'Loading MESA evolutionary phase milestones',
      'Loading MESA inlist_project Fortran namelist',
      'Loading MESA run_mesa.sh launcher script',
      'Loading MESA BibTeX citations',
    ],
    canvases: 3,
    tabs: 4,
    pointerSelectors: ['.mesa-preset-btn', '#mesa-wind-select', 'input[type="range"]'],
    lightSelector: '.mesa-modal-card',
    errorTexts: ['MESA inlist_project unavailable.', 'MESA run_mesa.sh unavailable.', 'MESA BibTeX unavailable.'],
  });

  itSharedSkeletonCss('Loading MESA stellar evolution summary KPIs');
});
