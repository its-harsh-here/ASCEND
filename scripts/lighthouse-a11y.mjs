#!/usr/bin/env node
// Lighthouse accessibility on every screen, in both themes (#24). Target from the plan: ≥ 98 everywhere.
//
//   npm run build && node scripts/lighthouse-a11y.mjs
//
// Serves dist/ with `vite preview`, drives one Chromium (remote debugging) with Playwright to open the demo
// journal and set the theme through the real UI, then audits each route in that same browser profile, so the
// screens have data. Writes lighthouse-a11y.json and exits non-zero below the threshold.
import { chromium } from '@playwright/test';
import lighthouse from 'lighthouse';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const THRESHOLD = Number(process.env.LH_MIN ?? 98);
const PORT = 4183;
const BASE = `http://localhost:${PORT}`;
const DEBUG_PORT = 9333;
const ROUTES = ['/', '/today', '/campaigns', '/campaigns/new', '/board', '/timeline', '/calendar', '/skills', '/focus', '/achievements', '/analytics', '/reviews', '/archive', '/settings'];

async function waitFor(url, ms = 30_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`timed out waiting for ${url}`);
}

async function setTheme(page, theme) {
  const toggle = page.getByTestId('theme-toggle');
  await toggle.waitFor();
  for (let i = 0; i < 3; i++) {
    const label = (await toggle.getAttribute('aria-label')) ?? '';
    if (new RegExp(`^Theme: ${theme}\\.`, 'i').test(label)) return;
    await toggle.click();
    await page.waitForFunction((l) => document.querySelector('[data-testid=theme-toggle]')?.getAttribute('aria-label') !== l, label);
  }
}

const server = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort'], { stdio: 'ignore' });
const results = [];
let browser;
try {
  await waitFor(BASE);
  // A persistent context IS the browser's default profile — the one Lighthouse opens its tab in — so the audits
  // see the demo journal and theme set up here. (A plain newContext() is a separate, incognito-like profile.)
  const profile = mkdtempSync(join(tmpdir(), 'ascend-lh-'));
  const context = await chromium.launchPersistentContext(profile, { args: [`--remote-debugging-port=${DEBUG_PORT}`] });
  browser = { close: async () => { await context.close(); rmSync(profile, { recursive: true, force: true }); } };
  for (const theme of ['dark', 'light']) {
    const page = await context.newPage();
    await page.goto(BASE);
    await page.evaluate(() => localStorage.setItem('ascend:mode', 'demo'));
    await page.reload();
    await setTheme(page, theme);
    for (const route of ROUTES) {
      const { lhr } = await lighthouse(`${BASE}/#${route}`, {
        port: DEBUG_PORT, onlyCategories: ['accessibility'], onlyAudits: ['dom-size'], disableStorageReset: true,
        formFactor: 'desktop', screenEmulation: { disabled: true }, output: 'json', logLevel: 'error',
      });
      // dom-size rides along so we can prove below that each audit saw a different, populated screen.
      const elements = lhr.audits['dom-size']?.numericValue ?? 0;
      const score = Math.round((lhr.categories.accessibility.score ?? 0) * 100);
      const failing = Object.values(lhr.audits).filter((a) => a.scoreDisplayMode === 'binary' && a.score === 0).map((a) => a.id);
      results.push({ theme, route, score, failing });
      results[results.length - 1].elements = elements;
      console.log(`${score >= THRESHOLD ? '✓' : '✘'} ${theme.padEnd(5)} ${route.padEnd(16)} ${score}  ${String(elements).padStart(5)} el${failing.length ? `  (${failing.join(', ')})` : ''}`);
    }
    await page.close();
  }
} finally {
  await browser?.close();
  server.kill();
}

writeFileSync('lighthouse-a11y.json', JSON.stringify({ threshold: THRESHOLD, results }, null, 2));

// Guard against auditing the wrong thing (e.g. a separate, empty browser profile showing onboarding on every
// route): the 14 screens of the demo journal differ a lot in size, so most audits must see distinct DOM sizes.
for (const theme of ['dark', 'light']) {
  const sizes = new Set(results.filter((r) => r.theme === theme).map((r) => r.elements));
  if (sizes.size < ROUTES.length - 3) {
    console.error(`Only ${sizes.size} distinct screens audited in ${theme} theme — Lighthouse is not seeing the app's routes.`);
    process.exit(2);
  }
}
const below = results.filter((r) => r.score < THRESHOLD);
const min = Math.min(...results.map((r) => r.score));
console.log(`\n${results.length} audits, lowest ${min}, threshold ${THRESHOLD}: ${below.length ? `${below.length} below` : 'all pass'}`);
process.exit(below.length ? 1 : 0);
