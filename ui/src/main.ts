import './styles/studio.css';
import { checkBackendHealth } from './api/client';
import { CommandPalette } from './components/CommandPalette';
import { Hdf5Modal } from './components/Hdf5Modal';
import { HelpModal } from './components/HelpModal';
import { ScaleRail } from './components/ScaleRail';
import { SpectraPane } from './components/SpectraPane';
import { SplitPane } from './components/SplitPane';
import { StatusBar } from './components/StatusBar';
import { TopHeader } from './components/TopHeader';
import { Viewport3D } from './components/Viewport3D';
import { store } from './state/store';
import { uisfx } from './utils/uisfx';

function bootstrap(): void {
  const root = document.getElementById('app');
  if (!root) return;

  const shell = document.createElement('div');
  shell.className = 'studio-shell';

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

  const body = document.createElement('div');
  body.className = 'studio-body';
  body.append(rail.el, split.el);

  shell.append(header.el, body, statusBar.el);
  root.append(shell, palette.el, hdf5Modal.el, helpModal.el, helpModal.updateEl);

  const ro = new ResizeObserver(() => handleResize());
  ro.observe(split.el);
  window.addEventListener('resize', handleResize);
  store.subscribe((_, changed) => {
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
    const openOverlay = document.querySelector<HTMLElement>(
      '.ion-zoom-backdrop.open, .modal-backdrop.open',
    );
    const hasOpenOverlay = Boolean(
      openOverlay &&
        !openOverlay.hidden &&
        window.getComputedStyle(openOverlay).display !== 'none',
    );
    if (
      isInput ||
      st.paletteOpen ||
      st.hdf5ModalOpen ||
      st.helpModalOpen ||
      st.updateModalOpen ||
      hasOpenOverlay ||
      Boolean(target?.closest('[role="dialog"]'))
    ) {
      return;
    }

    if (e.code === 'Space') {
      e.preventDefault();
      uisfx.play('ray');
      void spectra.castRay();
    } else if (!e.metaKey && !e.ctrlKey && !e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      e.preventDefault();
      const delta: -1 | 1 = e.key === 'ArrowLeft' ? -1 : 1;
      window.dispatchEvent(
        new CustomEvent<{ delta: -1 | 1 }>('cgs:step-sightline', { detail: { delta } }),
      );
    } else if (e.key === '1') {
      uisfx.play('select');
      store.patch({ layoutMode: 'split' });
    } else if (e.key === '2') {
      uisfx.play('select');
      store.patch({ layoutMode: '3d' });
    } else if (e.key === '3') {
      uisfx.play('select');
      store.patch({ layoutMode: 'spectra' });
    } else if (e.key === '[') {
      uisfx.play('click');
      store.patch({ railCollapsed: !st.railCollapsed });
    } else if (e.key.toLowerCase() === 't') {
      uisfx.play('click');
      store.patch({ theme: st.theme === 'dark' ? 'light' : 'dark' });
    } else if (e.key.toLowerCase() === 'o') {
      uisfx.play('click');
      store.patch({ autoOrbit: !st.autoOrbit });
    } else if (e.key.toLowerCase() === 'h') {
      uisfx.play('click');
      viewport.toggleHandsFree();
    } else if (e.key.toLowerCase() === 'r') {
      uisfx.play('click');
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
