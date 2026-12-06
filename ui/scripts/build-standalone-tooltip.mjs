#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const __dirname = dirname(fileURLToPath(import.meta.url));
const uiRoot = resolve(__dirname, '..');
const repoRoot = resolve(uiRoot, '..');
const entryPath = resolve(uiRoot, 'src/lib/unifiedTooltipStandaloneEntry.ts');
const standaloneSettingsPath = resolve(uiRoot, 'src/lib/standaloneTooltipSettings.ts');
const tooltipCssPath = resolve(uiRoot, 'src/styles/unified-tooltip.css');
const outPath = resolve(repoRoot, 'portals/shared/js/unifiedTooltip.js');

const MATH_AND_VAR_CSS = `
.cgs-math {
  font-variant-numeric: tabular-nums;
}
.cgs-math .cgs-var {
  font-family: var(--font-math-serif, 'STIX Two Math', 'Cambria Math', 'Times New Roman', Georgia, serif);
  font-style: italic;
  font-weight: inherit;
  padding-right: 0.04em;
}
.cgs-math sub,
.cgs-math sup {
  font-size: 0.72em;
  line-height: 0;
  position: relative;
  vertical-align: baseline;
  font-style: normal;
  font-family: var(--font-sans, var(--sans, system-ui, -apple-system, sans-serif));
}
.cgs-math sup { top: -0.42em; }
.cgs-math sub { top: 0.25em; }
.cgs-math sub sub { font-size: 0.84em; top: 0.18em; }
.cgs-math .cgs-supsub {
  display: inline-flex;
  flex-direction: column;
  align-items: flex-start;
  vertical-align: baseline;
  line-height: 0;
  margin-left: 0.03em;
}
.cgs-math .cgs-supsub sup,
.cgs-math .cgs-supsub sub {
  position: relative;
  display: block;
  line-height: 0.82;
  top: 0;
}
.cgs-math .cgs-supsub sup { transform: translateY(-0.34em); }
.cgs-math .cgs-supsub sub { transform: translateY(0.18em); }
body[data-math-mode='plain'] .cgs-math {
  font-family: var(--font-mono, var(--mono, ui-monospace, 'SF Mono', Menlo, monospace));
}
body[data-math-mode='plain'] .cgs-math .cgs-var {
  font-family: var(--font-mono, var(--mono, ui-monospace, 'SF Mono', Menlo, monospace));
  font-style: normal;
  padding-right: 0;
}
body[data-math-mode='plain'] .cgs-math sub,
body[data-math-mode='plain'] .cgs-math sup {
  font-family: var(--font-mono, var(--mono, ui-monospace, 'SF Mono', Menlo, monospace));
  font-size: 0.78em;
}
`;

export function buildStandaloneCssText() {
  const raw = readFileSync(tooltipCssPath, 'utf8')
    .replace(/var\(--z-tooltip\)/g, 'var(--z-tooltip, 9500)')
    .replace(
      /var\(--font-sans\)/g,
      'var(--font-sans, var(--sans, system-ui, -apple-system, sans-serif))',
    )
    .replace(
      /var\(--font-mono\)/g,
      "var(--font-mono, var(--mono, ui-monospace, 'SF Mono', Menlo, monospace))",
    )
    .replace(
      /var\(--font-math-serif\)/g,
      "var(--font-math-serif, 'STIX Two Math', 'Cambria Math', 'Times New Roman', Georgia, serif)",
    );
  return `${raw.trim()}\n${MATH_AND_VAR_CSS.trim()}\n`;
}

export async function generateStandaloneTooltipJs() {
  const cssText = buildStandaloneCssText();
  const res = await build({
    absWorkingDir: uiRoot,
    entryPoints: [entryPath],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    minify: false,
    sourcemap: false,
    banner: {
      js: '// GENERATED FROM ui/src/lib/unifiedTooltip.ts via ui/scripts/build-standalone-tooltip.mjs — DO NOT EDIT DIRECTLY.',
    },
    plugins: [
      {
        name: 'standalone-tooltip-adapters',
        setup(pluginBuild) {
          pluginBuild.onResolve({ filter: /^\.\.\/state\/settings$/ }, () => ({
            path: standaloneSettingsPath,
          }));
          pluginBuild.onResolve({ filter: /^\.\.\/styles\/unified-tooltip\.css$/ }, () => ({
            path: 'src/styles/unified-tooltip.css',
            namespace: 'cgs-inline-tooltip-css',
          }));
          pluginBuild.onLoad({ filter: /.*/, namespace: 'cgs-inline-tooltip-css' }, () => ({
            contents: `
              const STYLE_ID = 'cgs-unified-tooltip-styles';
              const CSS_TEXT = ${JSON.stringify(cssText)};
              if (typeof document !== 'undefined' && document.head && !document.getElementById(STYLE_ID)) {
                const style = document.createElement('style');
                style.id = STYLE_ID;
                style.textContent = CSS_TEXT;
                document.head.appendChild(style);
              }
              export default CSS_TEXT;
            `,
            loader: 'js',
          }));
        },
      },
    ],
  });

  const file = res.outputFiles[0];
  if (!file) {
    throw new Error('esbuild produced no output for standalone unifiedTooltip.js');
  }
  return file.text;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const code = await generateStandaloneTooltipJs();
  writeFileSync(outPath, code, 'utf8');
  console.log(`Wrote ${outPath} (${code.length} bytes)`);
}
