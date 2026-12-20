#!/usr/bin/env node
/**
 * Headless-browser smoke check for the four science portal pages (cgm, icm, ism, igm) (#2876).
 * usage: node scripts/qa_portal_pages.mjs <baseUrl> [chromeExecutable]
 * Needs playwright-core (not a project dependency): run from a directory that has it in node_modules.
 * Loads each portal in dark and light color schemes and exits 1 on HTTP >= 400, pageerror,
 * unexpected console.error, or an empty document body.
 */
import { createRequire } from 'node:module';

const { chromium } = createRequire(`${process.cwd()}/`)('playwright-core');
const [base, exe] = process.argv.slice(2);

if (!base) {
  console.error('usage: node scripts/qa_portal_pages.mjs <baseUrl> [chromeExecutable]');
  process.exit(2);
}

const PORTALS = ['cgm', 'icm', 'ism', 'igm'];
const SETTLE_MS = 2500;
const OPTIONAL_FETCH_RE =
  /^Failed to load resource\b.*\((?:https?:\/\/[^/]+)?(?:\/api\/|\/portals\/[^/]+\/data\/)[^)]*\)$/;

const browser = await chromium.launch({
  executablePath: exe || undefined,
  args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader'],
});

const failures = [];
try {
  for (const colorScheme of ['dark', 'light']) {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 }, colorScheme });
    await ctx.addInitScript(() => {
      try {
        sessionStorage.setItem('tng50.gpuLite', '1');
      } catch {}
    });
    for (const portal of PORTALS) {
      const path = `/portals/${portal}/index.html`;
      const page = await ctx.newPage();
      page.setDefaultTimeout(60000);
      const errs = [];
      page.on('pageerror', (err) => errs.push(`pageerror: ${String(err)}`));
      page.on('console', (msg) => {
        if (msg.type() !== 'error') return;
        const entry = `${msg.text()} (${msg.location()?.url ?? ''})`;
        if (!OPTIONAL_FETCH_RE.test(entry)) errs.push(`console.error: ${entry}`);
      });
      const resp = await page.goto(`${base.replace(/\/+$/, '')}${path}`, { waitUntil: 'load' });
      await page.waitForTimeout(SETTLE_MS);
      if (!resp || resp.status() >= 400) {
        errs.unshift(`HTTP ${resp ? resp.status() : 'none'}`);
      }
      const hasDom = await page.evaluate(() => Boolean(document.body && document.body.children.length > 0));
      if (!hasDom) errs.push('empty document.body');
      console.log(`[${errs.length ? 'FAIL' : 'PASS'}] ${path} (${colorScheme})`);
      for (const e of errs) failures.push(`${path} (${colorScheme}): ${e}`);
      await page.close();
    }
    await ctx.close();
  }
} finally {
  await browser.close();
}

for (const f of failures) console.error(`  - ${f}`);
process.exit(failures.length ? 1 : 0);
