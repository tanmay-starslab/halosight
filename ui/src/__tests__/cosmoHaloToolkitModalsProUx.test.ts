import { describe } from 'node:test';
import { AgamaToolkitModal } from '../components/AgamaToolkitModal';
import { CambClassToolkitModal } from '../components/CambClassToolkitModal';
import { ColossusToolkitModal } from '../components/ColossusToolkitModal';
import { HalotoolsToolkitModal } from '../components/HalotoolsToolkitModal';
import { itSharedSkeletonCss, itToolkitModalProUx } from '../test/toolkitModalProUx';

describe('Cosmology & Halo Toolkit Modals Pro-Studio UX (mounted)', () => {
  itToolkitModalProUx({
    name: 'CambClassToolkitModal',
    create: () => new CambClassToolkitModal(),
    runPath: '/api/toolkits/camb-class/run',
    skeletonLabels: [
      'Loading CAMB and CLASS cosmological KPIs',
      'Loading CAMB and CLASS derived cosmological parameters',
      'Loading CAMB and CLASS export scripts',
    ],
    canvases: 2,
    tabs: 4,
    pointerSelectors: ['.camb-close-btn', '.camb-select', '.camb-chip-btn', '.camb-range'],
    errorSelector: '.camb-error',
    lightSelector: '.camb-canvas-wrap',
    errorTexts: ['CAMB / CLASS derived parameters unavailable.', 'CAMB / CLASS export script unavailable.'],
  });

  itToolkitModalProUx({
    name: 'ColossusToolkitModal',
    create: () => new ColossusToolkitModal(),
    runPath: '/api/toolkits/colossus/run',
    skeletonLabels: [
      'Loading COLOSSUS cosmology and splashback KPIs',
      'Loading COLOSSUS Python script',
      'Loading COLOSSUS BibTeX citations',
    ],
    canvases: 2,
    tabs: 4,
    pointerSelectors: ['.colossus-tk-btn', '.colossus-tk-select', '.colossus-tk-range', '.colossus-tk-check'],
    lightSelector: '.colossus-tk-card',
    errorTexts: ['COLOSSUS Python script unavailable.', 'COLOSSUS BibTeX citations unavailable.'],
  });

  itToolkitModalProUx({
    name: 'HalotoolsToolkitModal',
    create: () => new HalotoolsToolkitModal(),
    runPath: '/api/toolkits/halotools/run',
    skeletonLabels: [
      'Loading halotools HOD and clustering KPIs',
      'Loading halotools Python script',
      'Loading halotools BibTeX citations',
    ],
    canvases: 3,
    tabs: 3,
    pointerSelectors: ['.ht-btn', '.ht-select', '.ht-range'],
    errorSelector: '.ht-error',
    lightSelector: '.ht-pre',
    errorTexts: ['halotools Python script unavailable.', 'halotools BibTeX citations unavailable.'],
  });

  itToolkitModalProUx({
    name: 'AgamaToolkitModal',
    create: () => new AgamaToolkitModal(),
    runPath: '/api/toolkits/agama/run',
    skeletonLabels: ['Loading Agama action-angle galactic dynamics KPIs'],
    canvases: 1,
    tabs: 4,
    pointerSelectors: ['.hs-agama-btn', '#hs-agama-preset', '#hs-agama-df'],
    errorSelector: '.hs-agama-error',
    lightSelector: '.hs-agama-modal',
  });

  itSharedSkeletonCss('Loading CAMB and CLASS cosmological KPIs');
});
