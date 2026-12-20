#!/usr/bin/env node
/**
 * Headless-browser smoke check for the five science portal pages (cgm, icm, ism, igm, unified3d) (#2876).
 * usage: node scripts/qa_portal_pages.mjs <baseUrl> [chromeExecutable]
 * Needs playwright-core (not a project dependency): run from a directory that has it in node_modules.
 * Loads each portal in dark and light color schemes and exits 1 on HTTP >= 400, pageerror,
 * unexpected console.error, or a body with no rendered non-script elements.
 */
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const PORTALS = ['cgm', 'icm', 'ism', 'igm', 'unified3d'];
export const SETTLE_MS = 2500;
export const OPTIONAL_FETCH_RE =
  /^Failed to load resource\b.*\((?:https?:\/\/[^/]+)?(?:\/api\/|\/portals\/[^/]+\/data\/)[^)]*\)$/;

export function collectPortalErrors(pageErrors, consoleErrors) {
  const errs = [];
  for (const err of pageErrors) errs.push(`pageerror: ${String(err)}`);
  for (const entry of consoleErrors) {
    if (!OPTIONAL_FETCH_RE.test(entry)) errs.push(`console.error: ${entry}`);
  }
  return errs;
}

export function hasRenderedPortalDom(body) {
  if (!body || !body.children) return false;
  return Array.from(body.children).some((el) => {
    const tag = String(el.tagName || '').toUpperCase();
    if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT') return false;
    const rect = typeof el.getBoundingClientRect === 'function' ? el.getBoundingClientRect() : null;
    const hasBox = Boolean(rect && (rect.width > 0 || rect.height > 0));
    const hasText = String(el.textContent || '').trim().length > 0;
    return hasBox || hasText || Boolean(el.childElementCount && el.childElementCount > 0);
  });
}

export async function runQaPortalPages(base, exe) {
  const { chromium } = createRequire(`${process.cwd()}/`)('playwright-core');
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
        const pageErrors = [];
        const consoleErrors = [];
        page.on('pageerror', (err) => pageErrors.push(err));
        page.on('console', (msg) => {
          if (msg.type() !== 'error') return;
          consoleErrors.push(`${msg.text()} (${msg.location()?.url ?? ''})`);
        });
        const resp = await page.goto(`${base.replace(/\/+$/, '')}${path}`, { waitUntil: 'load' });
        await page.waitForTimeout(SETTLE_MS);
        const errs = collectPortalErrors(pageErrors, consoleErrors);
        if (!resp || resp.status() >= 400) {
          errs.unshift(`HTTP ${resp ? resp.status() : 'none'}`);
        }
        const hasDom = await page.evaluate(
          `(${hasRenderedPortalDom.toString()})(document.body)`,
        );
        if (!hasDom) errs.push('empty document.body (no rendered portal DOM)');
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
  return failures.length ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [base, exe] = process.argv.slice(2);
  if (!base) {
    console.error('usage: node scripts/qa_portal_pages.mjs <baseUrl> [chromeExecutable]');
    process.exit(2);
  }
  const code = await runQaPortalPages(base, exe);
  process.exit(code);
}
