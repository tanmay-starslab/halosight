#!/usr/bin/env node
/**
 * Headless-browser layout check for the rail sections (Recent, Activity, Session).
 * usage: node scripts/qa_rail_sections_layout.mjs <baseUrl> <outDir> <label> [chromeExecutable]
 * Needs playwright-core (not a project dependency): run from a directory that has it in node_modules.
 * Exits 1 when an open section stack leaves an empty band below it, or the rail shifts after load.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const { chromium } = createRequire(`${process.cwd()}/`)('playwright-core'); // resolved from the working directory

const [base, out, label, exe] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const sizes = [[1280, 720], [1440, 900], [1920, 1080]];
const recent = Array.from({ length: 10 }, (_, i) => ({ id: `x${i}`, name: `TNG50 ${480000 + i * 37}`, suite: 'TNG50-1', scale: 'CGM' }));
const browser = await chromium.launch({ executablePath: exe || undefined, args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader'] });
const results = [];
let failed = false;
for (const [w, h] of sizes) {
  for (const theme of ['dark', 'light']) {
    for (const state of ['empty', 'populated']) {
      for (const railW of [null, 220]) {
        if (railW && (w !== 1280 || state !== 'populated')) continue;
        const ctx = await browser.newContext({ viewport: { width: w, height: h }, reducedMotion: 'reduce' });
        await ctx.addInitScript(([s, recentList, rw]) => {
          if (s === 'populated') localStorage.setItem('cgs.rail.recent.v1', JSON.stringify(recentList));
          if (rw) localStorage.setItem('cgs.rail.width.v1', String(rw));
        }, [state, recent, railW]);
        const page = await ctx.newPage();
        await page.goto(`${base}/?theme=${theme}`, { waitUntil: 'load' });
        await page.waitForSelector('.scale-rail .rail-quick-shortcuts', { timeout: 30000 });
        await page.waitForTimeout(1500);
        const measure = () => page.evaluate(() => {
          const r = (s) => { const e = document.querySelector(s); if (!e) return null; const b = e.getBoundingClientRect(); return { top: b.top, bottom: b.bottom, left: b.left, width: b.width, height: b.height }; };
          const secs = [...document.querySelectorAll('.rail-sections .rail-sec')].map((e) => e.getBoundingClientRect());
          const drawer = document.querySelector('.rail-drawer');
          return {
            rail: r('.scale-rail'), drawer: r('.rail-drawer'), shortcuts: r('.rail-quick-shortcuts'), stack: r('.rail-sections'),
            lastSecBottom: secs.length ? Math.max(...secs.map((b) => b.bottom)) : null,
            drawerScrolls: drawer.scrollHeight > drawer.clientHeight + 1,
            hScroll: document.documentElement.scrollWidth > innerWidth,
          };
        });
        const a = await measure();
        await page.waitForTimeout(2500);
        const b = await measure();
        const name = `${w}x${h}-${theme}-${state}${railW ? `-rail${railW}` : ''}-${label}`;
        await page.screenshot({ path: `${out}/${name}.png` });
        const rail = await page.$('.scale-rail');
        await rail.screenshot({ path: `${out}/${name}-rail.png` });
        const shift = Math.max(...['top', 'bottom', 'width'].map((k) => Math.abs((a.shortcuts?.[k] ?? 0) - (b.shortcuts?.[k] ?? 0))), Math.abs((a.rail?.width ?? 0) - (b.rail?.width ?? 0)));
        // Dead band: free height under the last content row of the drawer. With sections the stack must end at the drawer bottom.
        const deadBand = b.stack ? b.drawer.bottom - b.lastSecBottom : b.drawer.bottom - b.shortcuts.bottom;
        const ok = shift <= 1 && !b.hScroll && (b.stack ? deadBand <= 1 : true);
        if (label === 'after' && !ok) failed = true;
        results.push({ name, shift, deadBand: Math.round(deadBand), drawerScrolls: b.drawerScrolls, hScroll: b.hScroll, stackHeight: b.stack && Math.round(b.stack.height), ok });
        await ctx.close();
      }
    }
  }
}
await browser.close();
writeFileSync(`${out}/layout-${label}.json`, JSON.stringify(results, null, 2));
console.table(results);
process.exit(failed ? 1 : 0);
