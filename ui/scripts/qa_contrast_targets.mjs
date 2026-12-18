#!/usr/bin/env node
/**
 * Headless-browser check for text contrast (4.5:1) and interactive target size (24 px) on the
 * main shell, File and Help menus, and the Command Palette, in dark and light themes.
 * usage: node scripts/qa_contrast_targets.mjs <baseUrl> <outJson> [chromeExecutable]
 * Needs playwright-core (not a project dependency): run from a directory that has it in node_modules.
 * Contrast is computed from the resolved colours of each visible text element composited over its
 * ancestors' backgrounds; elements over images or gradients are skipped and counted. Exits 1 on any failure.
 */
import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const { chromium } = createRequire(`${process.cwd()}/`)('playwright-core');
const [base, out, exe] = process.argv.slice(2);

const measure = () => {
  const parse = (c) => {
    const m = c.match(/rgba?\(([^)]+)\)/);
    if (!m) return null;
    const p = m[1].split(/[ ,/]+/).filter(Boolean).map(Number);
    return [p[0], p[1], p[2], p.length > 3 ? p[3] : 1];
  };
  const lum = ([r, g, b]) => {
    const f = (v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4);
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  };
  const bgOf = (el) => {
    const stack = [];
    for (let e = el; e; e = e.parentElement) {
      const cs = getComputedStyle(e);
      if (cs.backgroundImage !== 'none') return null;
      const c = parse(cs.backgroundColor);
      if (c && c[3] > 0) stack.push(c);
      if (c && c[3] >= 1) break;
    }
    let base = [255, 255, 255];
    for (const c of stack.reverse()) base = base.map((v, i) => c[i] * c[3] + v * (1 - c[3]));
    return base;
  };
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const cs = getComputedStyle(el);
    return cs.visibility !== 'hidden' && cs.display !== 'none' && Number(cs.opacity) > 0.01;
  };
  const contrast = [];
  let skipped = 0;
  for (const el of document.querySelectorAll('body *')) {
    if (!visible(el) || el.closest('canvas, svg, iframe')) continue;
    const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim().length > 1);
    if (!own) continue;
    const cs = getComputedStyle(el);
    const fg = parse(cs.color);
    const bg = bgOf(el);
    if (!fg || !bg) { skipped += 1; continue; }
    const f = fg.slice(0, 3).map((v, i) => v * fg[3] + bg[i] * (1 - fg[3]));
    const [a, b] = [lum(f), lum(bg)];
    const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    const px = parseFloat(cs.fontSize);
    const large = px >= 24 || (px >= 18.66 && Number(cs.fontWeight) >= 700);
    if (ratio < (large ? 3 : 4.5)) {
      contrast.push({ sel: el.tagName.toLowerCase() + '.' + String(el.className).split(/\s+/).slice(0, 2).join('.'), text: el.textContent.trim().slice(0, 40), ratio: +ratio.toFixed(2) });
    }
  }
  const small = [];
  for (const el of document.querySelectorAll('button, a[href], [role=button], [role=menuitem], [role=tab], input:not([type=hidden]), select')) {
    if (!visible(el)) continue;
    const r = el.getBoundingClientRect();
    if (r.height < 24 || r.width < 24) {
      small.push({ sel: el.tagName.toLowerCase() + '.' + String(el.className).split(/\s+/).slice(0, 2).join('.'), w: Math.round(r.width), h: Math.round(r.height), label: (el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 30) });
    }
  }
  return { contrast, small, skipped };
};

const browser = await chromium.launch({ executablePath: exe || undefined, args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader'] });
const results = [];
for (const [w, h] of [[1024, 768], [1280, 720], [1440, 900], [1920, 1080]]) {
  for (const theme of ['dark', 'light']) {
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, reducedMotion: 'reduce' });
    const page = await ctx.newPage();
    await page.goto(`${base}/?theme=${theme}`, { waitUntil: 'load' });
    await page.waitForSelector('.menu-bar', { timeout: 30000 });
    await page.waitForTimeout(2500);
    const surfaces = [['shell', async () => {}],
      ['file-menu', async () => { await page.click('[data-menu="file"]'); await page.waitForTimeout(300); }],
      ['help-menu', async () => { await page.keyboard.press('Escape'); await page.click('[data-menu="help"]'); await page.waitForTimeout(300); }],
      ['palette', async () => { await page.keyboard.press('Escape'); await page.keyboard.press('Control+k'); await page.waitForTimeout(500); }]];
    for (const [name, open] of surfaces) {
      await open();
      const r = await page.evaluate(measure);
      results.push({ size: `${w}x${h}`, theme, surface: name, ...r });
    }
    await ctx.close();
  }
}
await browser.close();
writeFileSync(out, JSON.stringify(results, null, 1));
const bad = results.filter((r) => r.contrast.length || r.small.length);
for (const r of bad) console.log(r.size, r.theme, r.surface, 'contrast', r.contrast.length, 'small', r.small.length);
console.log(bad.length ? 'FAIL' : 'PASS', results.length, 'surfaces');
process.exit(bad.length ? 1 : 0);
