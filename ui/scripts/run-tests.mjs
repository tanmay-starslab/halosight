#!/usr/bin/env node
/**
 * Zero-dependency TypeScript unit test runner for HaloSight (`ui/`).
 *
 * Uses Vite's already-installed `esbuild` to bundle every `src/**\/__tests__/*.test.ts`
 * file into Node-executable ESM inside a temporary directory and runs Node's
 * built-in `node --test` runner. Exits non-zero on any build or test failure.
 */

import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const uiRoot = resolve(__dirname, '..');
const srcRoot = join(uiRoot, 'src');

function discoverTestFiles(dir) {
  const found = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      found.push(...discoverTestFiles(full));
    } else if (
      st.isFile() &&
      entry.endsWith('.test.ts') &&
      full.split(/[\\/]/).includes('__tests__')
    ) {
      found.push(full);
    }
  }
  return found.sort();
}

async function main() {
  const filters = process.argv.slice(2);
  let testFiles = discoverTestFiles(srcRoot);
  if (filters.length > 0) {
    testFiles = testFiles.filter((f) => filters.some((flt) => f.includes(flt)));
  }
  if (testFiles.length === 0) {
    console.error('No TypeScript test files found under ui/src/**/__tests__/*.test.ts');
    process.exit(1);
  }

  const emptyCssPlugin = {
    name: 'empty-css',
    setup(buildApi) {
      buildApi.onResolve({ filter: /\.css$/ }, (args) => ({
        path: args.path,
        namespace: 'empty-css',
      }));
      buildApi.onLoad({ filter: /.*/, namespace: 'empty-css' }, () => ({
        contents: '',
        loader: 'js',
      }));
    },
  };

  const nodeModulesDir = join(uiRoot, 'node_modules');
  const tempParent = existsSync(nodeModulesDir) ? nodeModulesDir : tmpdir();
  const outDir = mkdtempSync(join(tempParent, '.cgs-ui-tests-'));
  try {
    const builtFiles = [];
    for (const entry of testFiles) {
      const rel = relative(srcRoot, entry).replace(/\.ts$/, '.mjs');
      const outfile = join(outDir, rel);
      await build({
        entryPoints: [entry],
        outfile,
        bundle: true,
        format: 'esm',
        platform: 'node',
        target: 'node20',
        sourcemap: 'inline',
        external: ['node:*', 'happy-dom', 'axe-core'],
        plugins: [emptyCssPlugin],
        logLevel: 'warning',
      });
      builtFiles.push(outfile);
    }

    console.log(`Running ${builtFiles.length} TypeScript unit test suite(s)...`);
    const result = spawnSync(process.execPath, ['--test', ...builtFiles], {
      cwd: uiRoot,
      stdio: 'inherit',
    });

    if (result.error) {
      console.error('Failed to invoke node --test:', result.error);
      process.exit(1);
    }
    process.exit(result.status ?? 1);
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
