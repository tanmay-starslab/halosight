import { describe } from 'node:test';
import { AthenaToolkitModal } from '../components/AthenaToolkitModal';
import { EnzoGrackleToolkitModal } from '../components/EnzoGrackleToolkitModal';
import { GizmoFireToolkitModal } from '../components/GizmoFireToolkitModal';
import { SwiftToolkitModal } from '../components/SwiftToolkitModal';
import { makeMockSwiftResponse } from '../test/fixtures/swiftToolkitResponse';
import { itSharedSkeletonCss, itToolkitModalProUx } from '../test/toolkitModalProUx';

describe('Hydro-Simulation Toolkit Modals Pro-Studio UX (mounted)', () => {
  itToolkitModalProUx({
    name: 'AthenaToolkitModal',
    create: () => new AthenaToolkitModal(),
    runPath: '/api/toolkits/athena/run',
    skeletonLabels: [
      'Loading Athena++ and PLUTO MHD summary metrics',
      'Loading Athena++ and PLUTO conservation diagnostics',
      'Loading Athena++ athinput deck preview',
      'Loading PLUTO 4.4 pluto.ini deck preview',
    ],
    canvases: 2,
    tabs: 3,
    pointerSelectors: ['.athena-preset-btn', '.athena-chip', '#athena-solver-select', 'input[type="range"]'],
    lightSelector: '.athena-code-block',
    errorTexts: ['Athena++ athinput preview unavailable.'],
  });

  itToolkitModalProUx({
    name: 'EnzoGrackleToolkitModal',
    create: () => new EnzoGrackleToolkitModal(),
    runPath: '/api/toolkits/enzo-grackle/run',
    skeletonLabels: [
      'Loading Enzo and Grackle primordial cooling and AMR KPIs',
      'Loading Enzo parameter file and Grackle script preview',
    ],
    canvases: 1,
    tabs: 3,
    pointerSelectors: ['.enzo-btn-primary', '.enzo-close', '#enzo-preset', 'input[type="range"]'],
    lightSelector: '.enzo-code-pre',
    errorTexts: ['Enzo / Grackle export preview unavailable.'],
  });

  itToolkitModalProUx({
    name: 'GizmoFireToolkitModal',
    create: () => new GizmoFireToolkitModal(),
    runPath: '/api/toolkits/gizmo-fire/run',
    skeletonLabels: [
      'Loading GIZMO FIRE-2 feedback and outflow KPIs',
      'Loading gizmo_analysis Python script preview',
      'Loading fire_studio rendering script preview',
    ],
    canvases: 1,
    tabs: 4,
    pointerSelectors: ['.gizmo-fire-btn', '#gf-preset', 'input[type="range"]', '.gizmo-fire-checkbox-row'],
    lightSelector: '.gizmo-fire-dialog',
    errorTexts: ['gizmo_analysis script preview unavailable.'],
  });

  itToolkitModalProUx({
    name: 'SwiftToolkitModal',
    create: () => new SwiftToolkitModal(),
    runPath: '/api/toolkits/swift/run',
    success: () => makeMockSwiftResponse(),
    skeletonLabels: ['Loading SWIFT cosmological SPH diagnostics'],
    canvases: 5,
    tabs: 7,
    pointerSelectors: ['.swt-btn', '.swt-preset-btn', '.swt-select', 'input[type="range"]'],
    lightSelector: '.swt-canvas',
    errorTextSelector: '[data-swt-stage] .swt-subtitle',
  });

  itSharedSkeletonCss('Loading SWIFT cosmological SPH diagnostics');
});
