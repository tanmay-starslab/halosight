#!/usr/bin/env node
/**
 * Real-browser layout check for the update pill (header, right end).
 * usage: node scripts/qa_update_pill_layout.mjs <url> <outDir> <chromeHeadlessShell>
 * Needs playwright-core resolvable from the current directory (not a repo dependency).
 * Exit 1 on overlap, overflow, a pill that is not the right-most header item, or a popover off screen.
 */
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';

const [url, outDir, chrome] = process.argv.slice(2);
const { chromium } = createRequire(process.cwd() + '/')('playwright-core');
mkdirSync(outDir, { recursive: true });
const SIZES = [[1024, 700], [1280, 720], [1440, 900], [1920, 1080]];
const EPS = 0.5;
const NOTES = '### Highlights\n\n- **2D maps** now read the *real* cells of `data/dataset_registry.json`, see the [guide](https://example.org/guide).\n- Update pill\n- Left panel\n- Window sizes\n- Labs\n- Fixes\n\n43 added, 17 changed, 164 fixed.';
let failures = 0;
const fail = (m) => { failures++; console.log('FAIL', m); };

const rectsJs = () => {
  const vis = (el) => {
    const st = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    return st.display !== 'none' && st.visibility !== 'hidden' && !el.closest('[hidden]') && r.width > 1 && r.height > 1;
  };
  const header = document.querySelector('.top-header');
  const out = [];
  const add = (el, name) => {
    if (!vis(el)) return;
    const r = el.getBoundingClientRect();
    out.push({ name, l: r.left, r: r.right, t: r.top, b: r.bottom });
  };
  add(header.querySelector('.header-left'), 'left');
  const center = header.querySelector('.header-center');
  if (center) add(center, 'center');
  header.querySelectorAll('.header-right > *').forEach((el, i) => add(el, el.dataset.slot || el.className.split(' ')[0] || 'right' + i));
  // anything else that sits directly in the header (export, window controls) is measured too
  Array.from(header.children).forEach((el, i) => {
    if (el.matches('.header-left, .header-center, .header-right')) return;
    add(el, 'x-' + (el.dataset.openExport !== undefined ? 'export' : el.className.split(' ')[0] || i));
  });
  return { items: out, vw: innerWidth, hr: header.getBoundingClientRect().bottom };
};

const browser = await chromium.launch({ executablePath: chrome, args: ['--no-sandbox'] });
for (const theme of ['dark', 'light']) {
  for (const [w, h] of SIZES) {
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, reducedMotion: 'reduce' });
    const page = await ctx.newPage();
    // Header check only: under software GL the 3D view stalls the page for tens of seconds.
    await page.route('**/portals/**', (r) => r.abort());
    await page.route('**/api/check-update', (r) =>
      r.fulfill({
        json: {
          current_version: '0.9.3', latest_version: '9.9.9', update_available: true,
          release_url: 'https://github.com/tanmay-starslab/halosight/releases',
          notes: NOTES, assets: [], platform: 'linux', arch: 'x86_64', status: 'ok',
        },
      }),
    );
    await page.addInitScript((t) => { try { localStorage.setItem('cgs-theme', t); } catch {} document.documentElement.dataset.theme = t; }, theme);
    await page.goto(url, { waitUntil: 'load' });
    await page.waitForSelector('.top-header', { timeout: 60000 });
    await page.waitForTimeout(1500);
    const tag = `${w}x${h}-${theme}`;

    const hiddenAtStart = await page.$eval('[data-slot="update-pill"]', (el) => el.hidden);
    if (!hiddenAtStart) fail(`${tag}: pill visible while up to date`);

    // manual check through the command palette
    await page.screenshot({ path: `${outDir}/${tag}-before-palette.png` });
    await page.click('[data-action="open-palette"]', { force: true, timeout: 15000 });
    await page.fill('.palette-input', 'Check for Software');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.cgs-update-pop', { timeout: 10000 });
    await page.waitForTimeout(400);
    const label = await page.$eval('[data-slot="update-label"]', (el) => el.textContent);
    if (label !== 'Update available') fail(`${tag}: label ${label}`);
    const pop = await page.$eval('.cgs-update-pop', (el) => { const r = el.getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom }; });
    const pill = await page.$eval('[data-slot="update-pill"]', (el) => { const r = el.getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom }; });
    if (pop.l < -EPS || pop.r > w + EPS || pop.b > h + EPS || pop.t < pill.b - EPS) fail(`${tag}: popover placement ${JSON.stringify(pop)} pill ${JSON.stringify(pill)}`);
    if (Math.abs(pop.r - pill.r) > 12 && pop.r < w - 8) fail(`${tag}: popover not aligned to the pill`);
    const facts = await page.$eval('.cgs-update-pop', (el) => ({
      text: el.textContent, li: el.querySelectorAll('li').length, rich: el.querySelectorAll('strong, em, code, a[href^="https://example.org"]').length,
      actions: [...el.querySelectorAll('.cgs-update-actions > *')].map((b) => b.textContent), focus: document.activeElement?.textContent,
      wide: el.scrollWidth > el.clientWidth + 1,
    }));
    if (/[*#`]/.test(facts.text) || facts.li !== 6 || facts.rich !== 4) fail(`${tag}: notes not rendered ${JSON.stringify(facts)}`);
    if (facts.wide) fail(`${tag}: popover scrolls sideways`);
    if (facts.actions.at(-1) !== 'Skip this version' || facts.focus === 'Skip this version') fail(`${tag}: actions or focus ${JSON.stringify(facts)}`);
    // The palette returns focus to the search button, under the resting pointer; its tooltip must not lie over the popover.
    const stray = await page.evaluate(() => {
      const tip = document.querySelector('[data-cgs-tooltip].visible');
      const box = document.querySelector('.cgs-update-pop');
      if (!tip || !box) return null;
      const a = tip.getBoundingClientRect();
      const b = box.getBoundingClientRect();
      const anchor = tip.id ? document.querySelector(`[aria-describedby~="${tip.id}"]`) : null;
      const over = a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
      return over && !box.contains(anchor) ? tip.textContent : null;
    });
    if (stray) fail(`${tag}: a tooltip from outside covers the popover: ${stray}`);
    await page.screenshot({ path: `${outDir}/${tag}-popover.png` });
    await page.keyboard.press('Escape');
    await page.waitForTimeout(150);
    if (await page.$('.cgs-update-pop')) fail(`${tag}: Escape did not close the popover`);
    await page.click('[data-slot="update-pill"]');
    await page.waitForSelector('.cgs-update-pop');
    const focused = await page.evaluate(() => document.activeElement?.textContent);
    if (focused !== facts.actions[0]) fail(`${tag}: pill click focuses ${focused}, not ${facts.actions[0]}`);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(150);
    const focusOnPill = await page.evaluate(() => document.activeElement?.getAttribute('data-slot') === 'update-pill');
    if (!focusOnPill) fail(`${tag}: focus not returned to the pill`);

    for (const text of ['Update available', 'Downloading 100%', 'Updated to 99.99.99', 'Restart to update']) {
      await page.evaluate((t) => {
        const p = document.querySelector('[data-slot="update-pill"]');
        p.hidden = false;
        p.dataset.state = t === 'Restart to update' ? 'ready' : 'available';
        p.querySelector('[data-slot="update-label"]').textContent = t;
      }, text);
      await page.waitForTimeout(100);
      const { items, vw } = await page.evaluate(rectsJs);
      const p = items.find((i) => i.name === 'update-pill');
      if (!p) { fail(`${tag} ${text}: pill not measurable`); continue; }
      if (p.r > vw + EPS || p.l < -EPS) fail(`${tag} ${text}: pill off screen`);
      const others = items.filter((i) => i.name !== 'update-pill' && !i.name.startsWith('x-') && i.name !== 'left' && i.name !== 'center');
      const rightmost = Math.max(...others.map((i) => i.r));
      if (rightmost - p.r > EPS) fail(`${tag} ${text}: pill is not the right-most item of the right cluster`);
      console.log(tag, text, 'pill', Math.round(p.l), Math.round(p.r), 'items', items.map((i) => i.name + ':' + Math.round(i.l) + '-' + Math.round(i.r)).join(' '));
      for (let i = 0; i < items.length; i++) for (let j = i + 1; j < items.length; j++) {
        const a = items[i], b = items[j];
        if (a.l < b.r - EPS && b.l < a.r - EPS && a.t < b.b - EPS && b.t < a.b - EPS) fail(`${tag} ${text}: ${a.name} overlaps ${b.name}`);
      }
      const leaves = await page.evaluate(() => {
        const out = [];
        document.querySelectorAll('.top-header *').forEach((el) => {
          if (el.children.length && el.tagName !== 'svg') return;
          if (el.closest('svg') && el.tagName !== 'svg') return;
          const st = getComputedStyle(el);
          const r = el.getBoundingClientRect();
          if (st.display === 'none' || st.visibility === 'hidden' || el.closest('[hidden]') || r.width < 2 || r.height < 2) return;
          if (el.closest('.menu-dropdown, [role="menu"]') || el.classList.contains('cgs-ws-tab-indicator')) return;
          const host = el.closest('button, a, .segmented') || el;
          out.push({ n: (host.dataset.slot || host.className || host.tagName).toString().split(' ')[0] + ':' + (el.textContent || '').trim().slice(0, 14), host: host.__id ??= Math.random(), l: r.left, r: r.right, t: r.top, b: r.bottom });
        });
        return out;
      });
      for (let i = 0; i < leaves.length; i++) for (let j = i + 1; j < leaves.length; j++) {
        const a = leaves[i], b = leaves[j];
        if (a.host === b.host) continue;
        if (a.l < b.r - EPS && b.l < a.r - EPS && a.t < b.b - EPS && b.t < a.b - EPS) fail(`${tag} ${text}: content of ${a.n} overlaps ${b.n}`);
      }
      for (const i of items) if (i.r > vw + EPS) fail(`${tag} ${text}: ${i.name} leaves the viewport`);
      if (text === 'Restart to update') await page.screenshot({ path: `${outDir}/${tag}-ready.png`, clip: { x: 0, y: 0, width: w, height: 90 } });
    }
    await ctx.close();
  }
}
await browser.close();
console.log(failures ? `${failures} failure(s)` : 'ALL OK');
process.exit(failures ? 1 : 0);
