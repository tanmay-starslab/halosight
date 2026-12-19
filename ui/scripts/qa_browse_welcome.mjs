#!/usr/bin/env node
/**
 * Headless-browser check for the Browse list and the first-run card.
 * usage: node scripts/qa_browse_welcome.mjs <baseUrl> <outDir> <label> [chromeExecutable]
 * Needs playwright-core (not a project dependency): run from a directory that has it in node_modules.
 * Prints click-to-painted time for Browse (median of 7 fresh loads), DOM row count, and writes screenshots.
 * Exits 1 when, with label "after", Browse takes 100 ms or more, or the first-run card is missing/overlapping/returning.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const { chromium } = createRequire(`${process.cwd()}/`)('playwright-core');
const [base, out, label, exe] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ executablePath: exe || undefined, args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader'] });
const report = { label, browse: [], rows: null, welcome: [] };
let failed = false;

async function open(w, h, theme, recentJson) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, reducedMotion: 'reduce' });
  if (recentJson) await ctx.addInitScript((r) => localStorage.setItem('cgs.rail.recent.v1', r), recentJson);
  const page = await ctx.newPage();
  await page.goto(`${base}/?theme=${theme}`, { waitUntil: 'load' });
  await page.waitForSelector('.scale-rail .rail-quick-shortcuts', { timeout: 30000 });
  await page.waitForFunction(() => !/Loading catalog/.test(document.querySelector('[data-slot="object-count"]')?.textContent ?? 'Loading catalog'), null, { timeout: 60000 });
  await page.waitForTimeout(1500);
  return { ctx, page };
}

// 1. Browse open time, 1280x720 dark.
for (let i = 0; i < 7; i++) {
  const { ctx, page } = await open(1280, 720, 'dark');
  const r = await page.evaluate(async () => {
    const btn = document.querySelector('[data-action="toggle-browse"]');
    const t0 = performance.now();
    btn.click();
    await new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res)));
    const ms = performance.now() - t0;
    return { ms, rows: document.querySelectorAll('[data-slot="object-list"] [role="option"]').length };
  });
  report.browse.push(Math.round(r.ms));
  report.rows = r.rows;
  if (i === 0) {
    await page.screenshot({ path: `${out}/browse-1280x720-${label}.png` });
    // keyboard: End then Home reach the true ends of the list
    await page.focus('[data-slot="object-list"] [role="option"]');
    await page.keyboard.press('End');
    await page.waitForTimeout(300);
    report.endFocus = await page.evaluate(() => document.activeElement?.getAttribute('aria-posinset') + '/' + document.activeElement?.getAttribute('aria-setsize'));
    await page.screenshot({ path: `${out}/browse-end-1280x720-${label}.png` });
  }
  await ctx.close();
}
report.browseMedianMs = [...report.browse].sort((a, b) => a - b)[3];
if (label === 'after' && report.browseMedianMs >= 100) failed = true;

// 2. First-run card: fresh profile, both themes, 1280 and 1440; a returning profile has none.
const recent = JSON.stringify([{ id: 'cgm-488530', name: 'Subhalo 488530', suite: 'TNG50-1', scale: 'CGM' }]);
for (const [w, h] of [[1280, 720], [1440, 900]]) {
  for (const theme of ['dark', 'light']) {
    const { ctx, page } = await open(w, h, theme);
    const m = await page.evaluate(() => {
      const c = document.querySelector('.welcome-card');
      if (!c) return null;
      const b = c.getBoundingClientRect();
      const v = c.parentElement.getBoundingClientRect();
      return { left: b.left, right: b.right, top: b.top, bottom: b.bottom, inside: b.left >= v.left && b.right <= v.right && b.top >= v.top && b.bottom <= v.bottom, actions: c.querySelectorAll('.welcome-action').length };
    });
    await page.screenshot({ path: `${out}/welcome-3d-${w}x${h}-${theme}-${label}.png` });
    report.welcome.push({ w, h, theme, card: m });
    if (label === 'after' && (!m || !m.inside || m.actions !== 3)) failed = true;
    if (w === 1280 && theme === 'dark' && m) {
      await page.click('.welcome-card [data-action="dismiss"]');
      await page.reload({ waitUntil: 'load' });
      await page.waitForTimeout(2500);
      report.afterDismissReload = await page.evaluate(() => !!document.querySelector('.welcome-card'));
      if (label === 'after' && report.afterDismissReload) failed = true;
    }
    await ctx.close();
  }
}
{
  const { ctx, page } = await open(1280, 720, 'dark', recent);
  report.returningHasCard = await page.evaluate(() => !!document.querySelector('.welcome-card'));
  if (label === 'after' && report.returningHasCard) failed = true;
  await ctx.close();
}
// 3. 2D Maps empty state.
for (const theme of ['dark', 'light']) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 }, reducedMotion: 'reduce' });
  const page = await ctx.newPage();
  await page.goto(`${base}/?theme=${theme}&workspace=fits`, { waitUntil: 'load' });
  await page.waitForTimeout(9000);
  await page.screenshot({ path: `${out}/maps2d-1280x720-${theme}-${label}.png` });
  report[`maps2d_${theme}`] = await page.evaluate(() => {
    const e = document.querySelector('.cgs-fits-empty-state');
    return { visible: !!e && !e.hidden, example: !!document.querySelector('[data-action="empty-example"]:not([hidden])') };
  });
  await ctx.close();
}
await browser.close();
writeFileSync(`${out}/report-${label}.json`, JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
process.exit(failed ? 1 : 0);
