import { describe } from 'node:test';
import { PianistpyToolkitModal } from '../components/PianistpyToolkitModal';
import { PowderdayToolkitModal } from '../components/PowderdayToolkitModal';
import { ReboundToolkitModal } from '../components/ReboundToolkitModal';
import { SmartToolkitModal } from '../components/SmartToolkitModal';
import { VpfitToolkitModal } from '../components/VpfitToolkitModal';
import { itSharedSkeletonCss, itToolkitModalProUx } from '../test/toolkitModalProUx';

describe('Wave 177F Final-Batch Toolkit Modals Pro-Studio UX (mounted)', () => {
  itToolkitModalProUx({
    name: 'PianistpyToolkitModal',
    create: () => new PianistpyToolkitModal(),
    runPath: '/api/toolkits/pianistpy/run',
    skeletonLabels: [
      'Loading PIANISTpy equilibrium halo KPI',
      'Loading PIANISTpy anisotropic halo profiles and phase-space diagnostics',
    ],
    canvases: 1,
    tabs: 4,
    pointerSelectors: ['.hs-pianistpy-btn', '#pianistpy-preset'],
    errorSelector: '[data-role="error-banner"]',
    lightSelector: '.hs-pianistpy-error-box',
  });

  itToolkitModalProUx({
    name: 'PowderdayToolkitModal',
    create: () => new PowderdayToolkitModal(),
    runPath: '/api/toolkits/powderday/run',
    skeletonLabels: [
      'Loading Powderday dust radiative transfer and Firefly KPIs',
      'Loading Powderday panchromatic SED and Firefly inversion diagnostics',
    ],
    canvases: 1,
    tabs: 4,
    pointerSelectors: ['.pd-btn', 'select.pd-select', '.pd-range'],
    errorSelector: '[data-pd-error]',
    lightSelector: '.pd-error-banner',
  });

  itToolkitModalProUx({
    name: 'ReboundToolkitModal',
    create: () => new ReboundToolkitModal(),
    runPath: '/api/toolkits/rebound/run',
    skeletonLabels: [
      'Loading REBOUND symplectic integration KPIs',
      'Loading REBOUND osculating orbital elements table',
      'Loading REBOUND Python integration script',
      'Loading REBOUND BibTeX citations',
    ],
    canvases: 4,
    tabs: 3,
    pointerSelectors: ['.rebound-tk-btn', '.rebound-tk-select', '.rebound-tk-range'],
    errorSelector: '.rebound-tk-banner.error',
    errorTexts: ['REBOUND Python export unavailable.', 'REBOUND BibTeX unavailable.'],
  });

  itToolkitModalProUx({
    name: 'SmartToolkitModal',
    create: () => new SmartToolkitModal(),
    runPath: '/api/toolkits/smart/run',
    skeletonLabels: [
      'Loading SMART Bayesian MCMC posterior KPI',
      'Loading SMART radiative-transfer SED decomposition',
      'Loading SMART MCMC posterior corner plot',
      'Loading SMART posterior credible intervals and photometric bands',
      'Loading SMART Python bridge script and BibTeX',
    ],
    canvases: 2,
    tabs: 4,
    pointerSelectors: ['.sm-tk-btn', '.sm-tk-select', 'input[type="range"]'],
    errorSelector: '.sm-tk-error',
    errorTexts: ['SMART posterior tables unavailable.', 'SMART Python bridge export unavailable.'],
  });

  itToolkitModalProUx({
    name: 'VpfitToolkitModal',
    create: () => new VpfitToolkitModal(),
    runPath: '/api/toolkits/vpfit/run',
    skeletonLabels: [
      'Loading VPFIT reduced chi-squared and absorber metrics',
      'Loading VPFIT thermal and turbulent tie groups',
      'Loading VPFIT multi-component Voigt table',
      'Loading VPFIT multi-ion velocity profiles and residuals',
      'Loading VPFIT f26 and VoigtFit export deck',
    ],
    canvases: 1,
    tabs: 3,
    interact: (body) => body.querySelector<HTMLButtonElement>('[data-vpfit-add-comp]')!.click(),
    pointerSelectors: ['.vpfit-btn', '.vpfit-select', '.vpfit-cell-select', '.vpfit-del-btn'],
    errorSelector: '[data-vpfit-error]',
    lightSelector: '.vpfit-status-err',
    errorTexts: ['VPFIT / VoigtFit export unavailable.'],
  });

  itSharedSkeletonCss('Loading PIANISTpy anisotropic halo profiles and phase-space diagnostics');
});
