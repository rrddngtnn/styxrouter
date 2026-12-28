import assert from 'node:assert/strict';
import { known } from './redesign-api.fixture.mjs';
import { selectChoice } from './panel-select.browser.mjs';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const origin = new URL(process.env.PANEL_TEST_URL || 'http://127.0.0.1:5198').origin;
if (new URL(origin).hostname !== '127.0.0.1') throw Error('Local fixture only');
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, args: ['--no-sandbox'] });
const data = Array.from({ length: 30 }, (_, index) => ({ id: `provider/Nested.Model-${index}`, type: 'chat' }));
const version = { effectiveVersion: '4.0.0', cachedVersion: '4.0.0', observedVersion: '4.0.0', observedAt: '2026-01-02T08:15:30Z', pinnedVersion: null };
const fixtures = { ...known, '/v1/models': { data: [...data, data[0], { id: 'vector', type: 'embedding' }] },
  '/api/versions/zcode/status': version, '/api/versions/antigravity/ide/status': version, '/api/versions/antigravity/cli/status': version };

try {
  for (const [width, theme] of [[320, 'light'], [1440, 'dark']]) {
    const page = await browser.newPage({ viewport: { width, height: 880 }, reducedMotion: 'reduce' });
    page.setDefaultTimeout(8000);
    const writes = [], errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.addInitScript(theme => localStorage.setItem('styx-panel-preferences', JSON.stringify({ theme, language: 'en' })), theme);
    await page.route('**/*', route => {
      const req = route.request(), url = new URL(req.url());
      if (url.origin !== origin) return route.abort();
      if (req.method() !== 'GET') { writes.push(url.pathname); return route.abort(); }
      if (/^\/(api|v1)\//.test(url.pathname)) return route.fulfill({ json: fixtures[url.pathname] ?? {} });
      return route.continue();
    });
    await page.goto(`${origin}/panel/tools`);
    await page.locator('.tools-client-trigger').click();
    await page.getByRole('option', { name: 'Antigravity Desktop', exact: true }).click();
    const settings = page.locator('.tools-settings-toggle[aria-expanded="false"]');
    if (await settings.isVisible()) await settings.click();
    const picker = page.getByRole('combobox', { name: 'Antigravity model picker' });
    const textarea = page.getByLabel('Additional model IDs', { exact: false });
    await selectChoice(picker, 'pin');
    await textarea.fill('custom/Nested.Model');
    await selectChoice(picker, 'pin');
    assert.equal(await textarea.inputValue(), 'custom/Nested.Model', 'reselect must not reset the draft');
    await picker.focus();
    await picker.press('Enter');
    await page.getByRole('listbox').waitFor();
    await page.locator('[role="option"][data-value="pin"]:focus').waitFor();
    await page.keyboard.press('Home');
    await page.locator('[role="option"][data-value="discover"]:focus').waitFor();
    await page.keyboard.press('Enter');
    await textarea.waitFor({ state: 'detached' });
    assert.equal(await picker.getAttribute('data-value'), 'discover');

    await page.goto(`${origin}/panel/routing`);
    await page.getByRole('button', { name: 'New combo' }).first().click();
    const dialog = page.getByRole('dialog', { name: 'Create routing combo' });
    const input = dialog.getByRole('combobox', { name: 'Find target model' });
    await input.click();
    const list = page.getByRole('listbox');
    await list.waitFor();
    assert.equal(await list.getByRole('option').count(), 31);
    await input.press('ArrowUp');
    await page.waitForFunction(() => document.querySelector('.model-suggestions')?.scrollTop > 0);
    await input.press('Escape');
    await list.waitFor({ state: 'hidden' });
    assert.ok(await dialog.isVisible());
    assert.ok(await input.evaluate(el => document.activeElement === el));
    await input.fill('Nested.Model-12');
    await input.press('ArrowDown');
    await input.press('Enter');
    assert.equal(await input.inputValue(), data[12].id);
    assert.equal(await dialog.locator('textarea').inputValue(), '');
    await input.press('Enter');
    assert.equal(await dialog.locator('textarea').inputValue(), data[12].id);
    await input.fill('manual/Exact.ID');
    await input.press('Enter');
    assert.equal(await dialog.locator('textarea').inputValue(), `${data[12].id}\nmanual/Exact.ID`);
    await input.click();
    await list.waitFor();
    await input.press('Tab');
    await list.waitFor({ state: 'hidden' });

    await page.goto(`${origin}/panel/settings`);
    await page.locator('.version-drift-card').first().getByText('4.0.0', { exact: true }).first().waitFor();
    const cards = await page.locator('.version-drift-card').evaluateAll(cards => cards.map(card => {
      const [head, stats, form] = [...card.children].map(el => el.getBoundingClientRect());
      return { gaps: [stats.top - head.bottom, form.top - stats.bottom], height: card.offsetHeight, overflow: card.scrollWidth - card.clientWidth };
    }));
    assert.equal(cards.length, 3);
    for (const card of cards) { assert.ok(card.overflow <= 1); assert.ok(card.gaps.every(g => g > 0 && g <= 10)); }
    if (width > 1000) assert.equal(new Set(cards.map(card => card.height)).size, 1);
    assert.deepEqual(writes, []);
    assert.deepEqual(errors, []);
    await page.close();
    console.log(`PASS shared controls, keyboard, manual IDs, version spacing: ${width} ${theme}`);
  }
} finally { await browser.close(); }
