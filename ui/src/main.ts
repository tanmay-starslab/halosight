import './styles/studio.css';
import { checkBackendHealth } from './api/client';
import { CommandPalette } from './components/CommandPalette';
import { Hdf5Modal } from './components/Hdf5Modal';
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

  const header = new TopHeader();
  const rail = new ScaleRail();
  const viewport = new Viewport3D();
  const spectra = new SpectraPane();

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

  const body = document.createElement('div');
  body.className = 'studio-body';
  body.append(rail.el, split.el);

  shell.append(header.el, body, statusBar.el);
  root.append(shell, palette.el, hdf5Modal.el);

  // Keep WebGL2 + 2D Canvas crisp on resize & rail collapse
  const ro = new ResizeObserver(() => handleResize());
  ro.observe(split.el);
  window.addEventListener('resize', handleResize);
  store.subscribe((_, changed) => {
    if (changed.has('railCollapsed') || changed.has('layoutMode')) {
      window.setTimeout(handleResize, 165);
    }
  });

  // Keyboard-first studio shortcuts
  window.addEventListener('keydown', (e) => {
    const target = e.target as HTMLElement | null;
    const isInput =
      target?.tagName === 'INPUT' ||
      target?.tagName === 'TEXTAREA' ||
      target?.isContentEditable;

    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      store.patch({ paletteOpen: !store.get().paletteOpen, hdf5ModalOpen: false });
      return;
    }

    if (e.key === 'Escape') {
      if (store.get().paletteOpen || store.get().hdf5ModalOpen) {
        store.patch({ paletteOpen: false, hdf5ModalOpen: false });
      }
      return;
    }

    if (isInput || store.get().paletteOpen || store.get().hdf5ModalOpen) return;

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
      store.patch({ railCollapsed: !store.get().railCollapsed });
    } else if (e.key.toLowerCase() === 't') {
      store.patch({ theme: store.get().theme === 'dark' ? 'light' : 'dark' });
    }
  });

  // Global drag-and-drop HDF5 detection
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

  // Initial resize pass + Rust cgs-server health check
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
