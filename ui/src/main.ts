import './styles/studio.css';
import { checkBackendHealth } from './api/client';
import { CommandPalette } from './components/CommandPalette';
import { Hdf5Modal } from './components/Hdf5Modal';
import { HelpModal } from './components/HelpModal';
import { PortalHost } from './components/PortalHost';
import { ScaleRail } from './components/ScaleRail';
import { SpectraPane } from './components/SpectraPane';
import { SplitPane } from './components/SplitPane';
import { StatusBar } from './components/StatusBar';
import { TopHeader } from './components/TopHeader';
import { Viewport3D } from './components/Viewport3D';
import { store } from './state/store';

function bootstrap(): void {
  const root = document.getElementById('app');
  if (!root) return;

  const shell = document.createElement('div');
  shell.className = 'studio-shell';

  const portalHost = new PortalHost();
  const rail = new ScaleRail();
  const viewport = new Viewport3D();
  const spectra = new SpectraPane();

  const header = new TopHeader({
    onRecenter: () => viewport.recenterCamera(),
    onExportCsv: () => spectra.exportCsv(),
    onSavePng: () => viewport.exportSnapshotPng(),
    onToggleHandsFree: () => viewport.toggleHandsFree(),
  });

  const handleResize = () => {
    if (store.get().activeWorkspace !== 'local-hdf5') return;
    viewport.resize();
    spectra.resize();
  };

  const split = new SplitPane(viewport.el, spectra.el, handleResize);
  const statusBar = new StatusBar();
  const palette = new CommandPalette(() => {
    void spectra.castRay();
  });
  const hdf5Modal = new Hdf5Modal();
  const helpModal = new HelpModal();

  const nativeWorkbench = document.createElement('div');
  nativeWorkbench.className = 'native-workbench';
  nativeWorkbench.append(rail.el, split.el);

  const syncWorkspaceVisibility = () => {
    const isLocal = store.get().activeWorkspace === 'local-hdf5';
    nativeWorkbench.classList.toggle('hidden', !isLocal);
    if (isLocal) {
      window.setTimeout(handleResize, 30);
    }
  };
  syncWorkspaceVisibility();

  const body = document.createElement('div');
  body.className = 'studio-body';
  body.append(portalHost.el, nativeWorkbench);

  shell.append(header.el, body, statusBar.el);
  root.append(shell, palette.el, hdf5Modal.el, helpModal.el, helpModal.updateEl);

  const ro = new ResizeObserver(() => handleResize());
  ro.observe(split.el);
  window.addEventListener('resize', handleResize);
  store.subscribe((_, changed) => {
    if (changed.has('activeWorkspace')) {
      syncWorkspaceVisibility();
    }
    if (changed.has('railCollapsed') || changed.has('layoutMode')) {
      window.setTimeout(handleResize, 165);
    }
  });

  window.addEventListener('keydown', (e) => {
    const target = e.target as HTMLElement | null;
    const isInput =
      target?.tagName === 'INPUT' ||
      target?.tagName === 'TEXTAREA' ||
      target?.tagName === 'SELECT' ||
      target?.isContentEditable;

    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      const next = !store.get().paletteOpen;
      store.closeAllModals();
      store.patch({ paletteOpen: next });
      return;
    }

    if (e.key === 'Escape') {
      const st = store.get();
      if (st.paletteOpen || st.hdf5ModalOpen || st.helpModalOpen || st.updateModalOpen) {
        store.closeAllModals();
      }
      return;
    }

    const st = store.get();
    if (isInput || st.paletteOpen || st.hdf5ModalOpen || st.helpModalOpen || st.updateModalOpen) {
      return;
    }

    if (e.code === 'Space') {
      e.preventDefault();
      void spectra.castRay();
    } else if (e.key === '1') {
      store.patch({ layoutMode: 'split' });
    } else if (e.key === '2') {
      store.patch({ layoutMode: '3d' });
    } else if (e.key === '3') {
      store.patch({ layoutMode: 'spectra' });
    } else if (e.key === '[') {
      store.patch({ railCollapsed: !st.railCollapsed });
    } else if (e.key.toLowerCase() === 't') {
      store.patch({ theme: st.theme === 'dark' ? 'light' : 'dark' });
    } else if (e.key.toLowerCase() === 'o') {
      store.patch({ autoOrbit: !st.autoOrbit });
    } else if (e.key.toLowerCase() === 'h') {
      viewport.toggleHandsFree();
    } else if (e.key.toLowerCase() === 'r') {
      viewport.recenterCamera();
    }
  });

  window.addEventListener('dragover', (e) => {
    if (e.dataTransfer?.types.includes('Files')) {
      e.preventDefault();
    }
  });
  window.addEventListener('drop', (e) => {
    const file = e.dataTransfer?.files?.[0];
    if (file && /\.(hdf5|h5)$/i.test(file.name)) {
      e.preventDefault();
      store.patch({ hdf5ModalOpen: true });
    }
  });

  requestAnimationFrame(handleResize);
  void checkBackendHealth().then((health) => {
    if (health) {
      store.updateTelemetry({
        connected: true,
        cores: health.cores ?? store.get().telemetry.cores,
        memoryMb: health.memory_mb ?? store.get().telemetry.memoryMb,
      });
    }
  });
}

bootstrap();
