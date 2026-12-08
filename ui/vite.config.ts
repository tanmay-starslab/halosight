import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8787',
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
    target: 'es2022',
    chunkSizeWarningLimit: 700,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('src/data/catalog_901.json')) {
            return 'catalog-901';
          }
          if (
            id.includes('src/lib/toolkitIds.ts') ||
            id.includes('src/data/defaultShortcuts.ts') ||
            id.includes('src/state/shortcutsStore.ts')
          ) {
            return 'shell-meta';
          }
          if (id.includes('src/lib/toolkitRegistry.ts')) {
            return 'toolkit-registry';
          }
          if (id.includes('src/data/labsHubCatalog.ts')) {
            return 'labs-catalog';
          }
          if (id.includes('src/components/SpectraPane.ts')) {
            return 'spectra-pane';
          }
          if (id.includes('src/icons/coreControlIcons.ts')) {
            return 'core-control-icons';
          }
          if (id.includes('src/icons/shellGlassIcons.ts')) {
            return 'shell-glass-icons';
          }
          if (id.includes('src/utils/mathFormat.ts')) {
            return 'math-format';
          }
          if (id.includes('src/state/settingsStore.ts')) {
            return 'settings-store';
          }
          if (
            id.includes('src/icons/toolkitGlassIcons.ts') ||
            id.includes('src/icons/labGlassIcons.ts') ||
            id.includes('src/icons/renderGlassIcons.ts')
          ) {
            return 'glass-icons-lazy';
          }
          if (id.includes('src/api/coreClient.ts')) {
            return 'api-core';
          }
          if (id.includes('src/api/client.ts')) {
            return 'api-extended';
          }
          return undefined;
        },
      },
    },
  },
});
