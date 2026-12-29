import assert from 'node:assert/strict';
import { known } from './redesign-api.fixture.mjs';

// Run against the loopback Vite development server. The browser requests
// source modules by path, so this catches accidental eager page imports.
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE);
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, args: ['--no-sandbox'] });
const origin = 'http://127.0.0.1:5198';
try {
  const page = await browser.newPage({ reducedMotion: 'reduce' });
  const pages = new Set();
  const reads = [];
  let empty = true;
  let failChunk = false;
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    const file = url.pathname.match(/\/src\/pages\/(\w+)\.tsx$/)?.[1];
    if (file) pages.add(file);
    if (file === 'Audit' && failChunk) return route.abort();
    if (!/^\/(api|v1)\//.test(url.pathname)) return route.continue();
    reads.push(url.pathname + url.search);
    if (empty && url.pathname === '/api/usage/analytics') {
      return route.fulfill({ json: { summary: null, dailyTrend: [], byModel: [] } });
    }
    return route.fulfill({ json: known[url.pathname] ?? {} });
  });
  await page.goto(origin + '/panel/');
  await page.getByText('No model usage recorded in this range.').waitFor();
  await page.getByText('No recent requests').waitFor();
  assert.ok(pages.has('Dashboard'));
  for (const name of ['Tools', 'Usage', 'Providers', 'Login', 'Quota', 'Settings']) assert.ok(!pages.has(name), name);
  assert.ok(reads.includes('/api/usage/analytics?range=7d&view=overview'));
  assert.ok(!reads.some(path => path.startsWith('/v1/models')));
  empty = false;
  await Promise.all([
    page.waitForRequest(req => new URL(req.url()).pathname === '/v1/models'),
    page.getByRole('button', { name: '30d', exact: true }).click(),
  ]);
  await page.locator('a.nav-link[href="/panel/usage"]').first().click();
  await page.getByRole('heading', { name: 'Usage', exact: true }).waitFor();
  assert.ok(pages.has('Usage'));
  assert.ok(!pages.has('Tools'));
  failChunk = true;
  await page.locator('a.nav-link[href="/panel/audit"]').first().click();
  await page.getByText('Unable to load this page.').waitFor();
  failChunk = false;
  await page.getByRole('button', { name: 'Reload' }).click();
  await page.getByRole('heading', { name: 'Audit log', exact: true }).waitFor();
  console.log('PASS lazy routes, overview-only requests, optional catalog, failed chunk recovery');
} finally {
  await browser.close();
}
