// Source-level on purpose: HiDPI scale, themed backgrounds and axis drawing happen on a stub 2D context with no pixels in happy-dom; real behaviour covered by the pure formatter and colorbar tests in this file (the per-modal export wiring is source-checked only, no browser job covers it).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { formatSciUnicode, parseMathRuns } from '../../utils/mathFormat';
import { resolveActiveFieldWindow } from '../../data/catalog';
import {
  getColormapGradientStops,
  resolveFieldColorbarMeta,
} from '../FigureComposerModal';

const readComponent = (name: string): string =>
  readFileSync(resolve(process.cwd(), 'src', 'components', name), 'utf8');

describe('Audit 36: UI Chart Axes, Legends, Tooltips & Publication Export Fidelity', () => {
  it('Finding 1: FigureComposerModal uses themed plot captures, active colormap, and numeric colorbar ticks', () => {
    const infernoStops = getColormapGradientStops('inferno', 5);
    const viridisStops = getColormapGradientStops('viridis', 5);
    const cividisStops = getColormapGradientStops('cividis', 5);
    assert.equal(infernoStops.length, 5);
    assert.equal(viridisStops.length, 5);
    assert.notEqual(
      infernoStops[2].color,
      viridisStops[2].color,
      'Viridis mid-stop must differ from Inferno',
    );
    assert.notEqual(
      infernoStops[4].color,
      cividisStops[4].color,
      'Cividis high-stop must differ from Inferno',
    );

    const tempMeta = resolveFieldColorbarMeta('temperature');
    assert.equal(tempMeta.minLabel, '4.0');
    assert.equal(tempMeta.maxLabel, '7.0');
    assert.ok(tempMeta.unitLabel.includes('K'));

    const customMeta = resolveFieldColorbarMeta('density', [-4.5, 0.5], 'log n_H (cm^-3)');
    assert.equal(customMeta.minLabel, '-4.5');
    assert.equal(customMeta.maxLabel, '0.5');
    assert.equal(customMeta.unitLabel, 'log n_H (cm^-3)');

    const src = readComponent('FigureComposerModal.ts');
    assert.ok(
      src.includes('ctx.captureSpectraCanvas(this.figTheme)'),
      'FigureComposerModal must pass figTheme to captureSpectraCanvas',
    );
    assert.ok(
      src.includes('ctx.captureAnalysisCanvas(this.figTheme)'),
      'FigureComposerModal must pass figTheme to captureAnalysisCanvas',
    );
    assert.ok(
      src.includes('this.recaptureThemedPlotCanvases()'),
      'FigureComposerModal must re-capture themed canvases on theme toggle',
    );
    assert.ok(
      src.includes('cgsActiveCmapGrad') && !src.includes('cgsInfernoGrad'),
      'SVG colorbar must use active colormap gradient rather than hardcoded Inferno',
    );
  });

  it('Finding 2: MockSpsModal passes zero raw $...$ LaTeX to drawMathText and parseMathRuns strips LaTeX macros', () => {
    const mockSrc = readComponent('MockSpsModal.ts');
    const drawMathLines = mockSrc
      .split('\n')
      .filter((line) => line.includes('drawMathText('));
    assert.ok(drawMathLines.length >= 10, 'Expected drawMathText calls in MockSpsModal.ts');
    for (const line of drawMathLines) {
      const sanitized = line.replace(/\$\{[^}]*\}/g, '');
      assert.equal(
        /\$[^$]+\$/.test(sanitized),
        false,
        `Raw LaTeX $...$ found in MockSpsModal drawMathText(): ${line.trim()}`,
      );
    }

    // Defense-in-depth in parseMathRuns()
    const samples = [
      'Rest Wavelength $\\lambda_{\\rm rest}$ (Å)',
      'Worthey+97 $\\mathrm{H}\\delta_A$ (Å)',
      'SFR ($M_\\odot\\,\\mathrm{yr}^{-1}$)',
      'Cumulative $M_\\star$',
    ];
    for (const sample of samples) {
      const runs = parseMathRuns(sample);
      const joined = runs
        .map((r) => (r.stacked ? `${r.stacked.sup}${r.stacked.sub}` : r.text))
        .join('');
      assert.equal(joined.includes('$'), false, `Literal $ leaked in parseMathRuns(${sample})`);
      assert.equal(joined.includes('\\'), false, `Literal backslash leaked in parseMathRuns(${sample})`);
    }
  });

  it('Finding 3: FitsWorkspace uses light background/overlays in Light mode and exports 2x HiDPI PNG with axes and colorbar', () => {
    const src = readComponent('FitsWorkspace.ts');
    assert.equal(
      src.includes("st.theme === 'light' ? '#0d1522'"),
      false,
      'FitsWorkspace must not hardcode dark navy #0d1522 in Light theme',
    );
    assert.ok(
      src.includes("isLight ? '#f4f5f7' : '#060911'"),
      'FitsWorkspace must use a light canvas background in Light mode',
    );
    assert.ok(
      src.includes("isLight ? 'rgba(255, 255, 255, 0.92)'"),
      'FitsWorkspace sightline pill must adapt to Light theme',
    );
    assert.ok(
      src.includes('off.width = baseW * scale') && src.includes('const scale = 2;'),
      'FitsWorkspace exportCanvasPng must render at 2x HiDPI offscreen',
    );
    assert.ok(
      src.includes('X (${coordUnit})') && src.includes('Y (${coordUnit})'),
      'FitsWorkspace exportCanvasPng must draw coordinate axis labels',
    );
  });

  it('Finding 4: All six science modals export 2x HiDPI PNGs with aspect-ratio preservation', () => {
    const aspectCheckedModals = ['DiskIsmModal.ts', 'MorphEnvModal.ts', 'IfuViewerModal.ts'];
    for (const file of aspectCheckedModals) {
      const src = readComponent(file);
      assert.ok(src.includes('const scale = 2;'), `${file} must export at 2x HiDPI scale`);
      assert.ok(
        src.includes('Math.min(') && src.includes('setTransform(scale, 0, 0, scale, 0, 0)'),
        `${file} must preserve aspect ratio and apply 2x transform`,
      );
    }

    const tsSrc = readComponent('TimeSeriesStudioModal.ts');
    assert.ok(
      tsSrc.includes('scratch.width = exportW * scale') &&
        tsSrc.includes('this.renderFrameToCanvas(scratch, frames[i], exportW, exportH, scale)'),
      'TimeSeriesStudioModal exportPngFrames must render at 2x HiDPI',
    );

    const bayesSrc = readComponent('BayesianAbsorberModal.ts');
    assert.ok(
      bayesSrc.includes('off.width = Math.round(baseW * scale)') &&
        bayesSrc.includes('_2x.png'),
      'BayesianAbsorberModal exportPng must export 2x HiDPI offscreen canvas',
    );

    const compareSrc = readComponent('MultiSimCompareModal.ts');
    assert.ok(
      compareSrc.includes('off.width = Math.round(baseW * scale)') &&
        compareSrc.includes('_2x.png'),
      'MultiSimCompareModal exportPng must export 2x HiDPI offscreen canvas',
    );
  });

  it('Finding 5: Four simulation toolkit modals adapt to Light theme; SWIFT & Pynbody draw numeric axis ticks and avoid legend overlap', () => {
    for (const file of [
      'SwiftToolkitModal.ts',
      'PynbodyToolkitModal.ts',
      'GizmoFireToolkitModal.ts',
      'RamsesToolkitModal.ts',
    ]) {
      const src = readComponent(file);
      assert.ok(
        src.includes("store.get().theme === 'light'") && src.includes("bg: '#ffffff'"),
        `${file} must check Light theme and render a light canvas background`,
      );
    }

    const swiftSrc = readComponent('SwiftToolkitModal.ts');
    assert.ok(
      swiftSrc.includes('xTicks?: Array<{ pos: number; label: string }>') &&
        swiftSrc.includes('yTicks?: Array<{ pos: number; label: string }>'),
      'SwiftToolkitModal.drawAxes must render numeric X and Y ticks',
    );
    assert.equal(
      swiftSrc.includes('this.drawLegend(ctx, pad.l + 8, pad.t + 14, ['),
      false,
      'SwiftToolkitModal baryon-fraction legend must not overlap top-left Omega_b/Omega_m reference line',
    );

    const pynbodySrc = readComponent('PynbodyToolkitModal.ts');
    assert.ok(
      pynbodySrc.includes('domain?: {') && pynbodySrc.includes('xv.toFixed(xd)'),
      'PynbodyToolkitModal.drawAxes must render numeric X and Y tick values',
    );
  });

  it('Finding 6: MapPanel.renderExportToCanvas fills opaque theme background and re-renders directly at HiDPI', () => {
    const src = readComponent('MapPanel.ts');
    assert.ok(
      src.includes('this.drawToContext(ctx, w, h, themeOverride, true)'),
      'MapPanel.renderExportToCanvas must re-render directly via drawToContext with opaque background',
    );
    assert.ok(
      src.includes("const bg = isLight ? '#ffffff' : '#090a0e'"),
      'MapPanel must fill a theme-appropriate background on export',
    );
  });

  it('Finding 7: ExportModal Journal Light export re-renders natively without ctx.filter invert()', () => {
    const src = readComponent('ExportModal.ts');
    assert.equal(
      src.includes('invert(1) hue-rotate(180deg)'),
      false,
      'ExportModal must not invert quantitative scientific colormaps with ctx.filter',
    );
    assert.ok(
      src.includes('ctx.captureRightCanvases(this.figureTheme)'),
      'ExportModal must pass figureTheme to captureRightCanvases for native Light/Dark rendering',
    );
  });

  it('Finding 8: formatSciUnicode formats scientific notation cleanly and modals do not pass raw toExponential() to fillText()', () => {
    assert.equal(formatSciUnicode(0), '0');
    assert.equal(formatSciUnicode(1e-35), '0');
    assert.equal(formatSciUnicode(1.5e-14, 1), '1.5\u00d710\u207b\u00b9\u2074');
    assert.equal(formatSciUnicode(-2.3e-4, 1), '\u22122.3\u00d710\u207b\u2074');
    assert.equal(formatSciUnicode(1e-3, 0), '10\u207b\u00b3');
    assert.equal(formatSciUnicode(Number.NaN), '—');

    for (const file of [
      'RadexToolkitModal.ts',
      'GalpyToolkitModal.ts',
      'ProspectorToolkitModal.ts',
      'RadioObservatoryModal.ts',
      'ShocksCavitiesModal.ts',
    ]) {
      const src = readComponent(file);
      assert.ok(src.includes('formatSciUnicode'), `${file} must use formatSciUnicode for canvas labels`);
      const fillTextWithExp = src
        .split('\n')
        .filter((line) => line.includes('fillText(') && line.includes('.toExponential('));
      assert.equal(
        fillTextWithExp.length,
        0,
        `${file} must not pass raw .toExponential() to ctx.fillText(): ${fillTextWithExp.join(' | ')}`,
      );
    }
  });

  it('Review fixes: preserves SpectraPane hit-test layouts, passes rendered field window/unit, and matches FITS colorbar to active stretch', () => {
    // 1. SpectraPane.renderExportCanvas saves and restores lastStackLayout & lastDetectLayout
    const spectraSrc = readComponent('SpectraPane.ts');
    assert.ok(
      spectraSrc.includes('const prevStackLayout = this.lastStackLayout;') &&
        spectraSrc.includes('const prevDetectLayout = this.lastDetectLayout;') &&
        spectraSrc.includes('this.lastStackLayout = prevStackLayout;') &&
        spectraSrc.includes('this.lastDetectLayout = prevDetectLayout;'),
      'SpectraPane.renderExportCanvas must save and restore live hit-test layouts',
    );

    // 2. Active field window & unit resolution matches live shader window, THOR/Nelson16 presets, and emission lines
    const thorWin = resolveActiveFieldWindow({
      renderMode: 'volume',
      activeField: 'T',
      transferPreset: 'thor',
    });
    assert.deepEqual(thorWin.fieldRange, [3.9, 6.3]);
    assert.equal(thorWin.fieldUnit, 'log₁₀ T (K)');

    const nelsonWin = resolveActiveFieldWindow({
      renderMode: 'volume',
      activeField: 'T',
      transferPreset: 'nelson16',
    });
    assert.deepEqual(nelsonWin.fieldRange, [4.4, 6.3]);

    const liveOverride = resolveActiveFieldWindow({
      renderMode: 'volume',
      activeField: 'T',
      transferPreset: 'thor',
      liveRange: [4.1, 5.9],
    });
    assert.deepEqual(liveOverride.fieldRange, [4.1, 5.9]);

    const emisWin = resolveActiveFieldWindow({
      renderMode: 'emission',
      activeField: 'nH',
      activeEmissionLine: 'Ha_6563',
    });
    assert.deepEqual(emisWin.fieldRange, [-21.5, -14.5]);
    assert.ok(emisWin.fieldUnit.includes('SB'));

    const mainSrc = readFileSync(resolve(process.cwd(), 'src', 'main.ts'), 'utf8');
    assert.ok(
      mainSrc.includes('fieldRange: activeFieldWin.fieldRange') &&
        mainSrc.includes('fieldUnit: activeFieldWin.fieldUnit') &&
        mainSrc.includes('viewport.getActiveColorbarRange()'),
      'main.ts must pass active rendered fieldRange and fieldUnit into FigureComposerContext',
    );

    // 3. FitsWorkspace export colorbar uses cached stretch bounds (e.g. zscale) rather than raw data extrema
    const fitsSrc = readComponent('FitsWorkspace.ts');
    assert.ok(
      fitsSrc.includes('stretchLo: sctx.lo') &&
        fitsSrc.includes('stretchHi: sctx.hi') &&
        fitsSrc.includes('this.rasterCache.stretchLo') &&
        fitsSrc.includes('this.rasterCache.stretchHi'),
      'FitsWorkspace exportCanvasPng must reuse stretchLo/stretchHi matching the rendered raster',
    );
  });
});
