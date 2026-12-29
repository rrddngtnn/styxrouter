import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { browserEvidencePath } from './browser-paths.mjs';
import { known } from './redesign-api.fixture.mjs';
import { selectChoice } from './panel-select.browser.mjs';

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE);
const origin = new URL(process.env.PANEL_TEST_URL || 'http://127.0.0.1:5198').origin;
assert.equal(new URL(origin).hostname, '127.0.0.1');
const out = browserEvidencePath('r7-tools');
await mkdir(out, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, args: ['--no-sandbox'] });
const key = 'synthetic-secret-sentinel';
const manual = 'private/Org/Exact.Model';
const desktopClaude = 'vendor/claude-sonnet-4-6';
const desktopGpt = 'openai/fixture-model';
const desktopGemini = 'google/gemini-pro';
const desktopAlias = 'claude/openai/fixture-model';
const desktopNoThink = 'no-think/openai/fixture-model';
const desktopCombo = 'Team [Fallback]';
const results = [];

async function checkLayout(page, name) {
  const layout = await page.evaluate(() => {
    const controls = document.querySelectorAll('.tools-page :is(button,input,textarea,summary,.tools-snippet-head), .panel-search-select');
    const overflow = [...controls].filter(node => {
      const r = node.getBoundingClientRect();
      return r.width && (r.left < -1 || r.right > innerWidth + 1 || (node.matches('.tools-snippet-head') && node.scrollWidth > node.clientWidth + 1));
    }).map(node => node.className);
    return { overflow, width: document.documentElement.scrollWidth - innerWidth,
      preview: document.querySelector('.tools-snippet-body')?.getBoundingClientRect().top + scrollY };
  });
  assert.deepEqual(layout.overflow, [], name);
  assert.ok(layout.width <= 1, name);
  if (name !== 'reference') {
    assert.equal(await page.locator('.tools-snippet-body').count(), 1);
    assert.ok(layout.preview > 0 && layout.preview < page.viewportSize().height, `${name}: preview starts at ${layout.preview}`);
  }
}

async function exercise(width, theme, language) {
  const mobile = width < 600;
  const page = await browser.newPage({ viewport: { width, height: mobile ? 680 : 900 }, hasTouch: mobile, reducedMotion: 'reduce' });
  const errors = [], requests = [];
  const local = (en, id) => language === 'en' ? en : id;
  page.setDefaultTimeout(7000);
  page.setDefaultNavigationTimeout(15000);
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(prefs => {
    localStorage.setItem('styx-panel-preferences', JSON.stringify(prefs));
    window.__copies = [];
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async text => {
      if (window.__rejectCopy) throw Error('denied');
      window.__copies.push(text);
    } } });
  }, { theme, language });
  await page.route('**/*', route => {
    const req = route.request(), url = new URL(req.url());
    if (url.origin !== origin) return route.abort();
    if (req.method() !== 'GET') {
      requests.push({ method: req.method(), path: url.pathname, auth: req.headers().authorization === `Bearer ${key}`, body: req.postDataJSON() });
      if (url.pathname.endsWith('/v1/messages')) {
        assert.equal(req.headers()['anthropic-version'], '2023-06-01');
        assert.equal(req.headers()['x-styx-client'], 'claude-desktop');
        if (requests.filter(r => r.path === url.pathname).length > 2) {
          return route.fulfill({ json: { type: 'error', error: { message: `denied ${key}` } } });
        }
        return route.fulfill({ json: { type: 'message', role: 'assistant', content: [
          { type: 'thinking', thinking: 'private' }, { type: 'text', text: `Messages fixture reply ${key}` },
        ] } });
      }
      if (requests.length === 2) return route.fulfill({ json: { status: 'failed', error: { message: `fixture error ${key}` } } });
      return route.fulfill({ json: { output: [{ type: 'reasoning' }, { type: 'message', content: [{ type: 'output_text', text: `fixture reply ${key}` }] }] } });
    }
    if (url.pathname === '/v1/models') return route.fulfill({ json: { data: [
      ...known['/v1/models'].data, { id: desktopClaude, type: 'chat' }, { id: desktopCombo, owned_by: 'combo', type: 'chat' },
      { id: desktopAlias, name: 'Fixture gateway alias', type: 'chat' }, { id: desktopNoThink, type: 'chat' },
      { id: 'vendor/claude-image', type: 'image' },
    ] } });
    if (/^\/(api|v1)\//.test(url.pathname)) return route.fulfill({ json: known[url.pathname] ?? {} });
    return route.continue();
  });

  const client = page.locator('.tools-client-trigger');
  const menu = page.locator('.panel-search-select');
  const search = menu.getByRole('combobox');
  const code = page.locator('.tools-snippet-body');
  const examples = page.locator('.tools-recipes').getByRole('tab');
  const toggle = page.locator('.tools-settings-toggle');
  const secret = page.locator('#tools-key');
  const target = page.locator('.panel-model-picker input');
  const dialog = page.locator('.styx-confirmation');
  const actions = page.locator('.tools-snippet-head');
  const clipboard = () => page.evaluate(() => window.__copies);
  const shot = async name => {
    await page.evaluate(() => scrollTo(0, 0));
    await checkLayout(page, name);
    await page.screenshot({ path: `${out}/${name}-${width}-${theme}-${language}.png` });
  };
  const settings = async open => {
    if (mobile && (await toggle.getAttribute('aria-expanded') === 'true') !== open) await toggle.click();
  };
  const confirm = async accept => {
    await dialog.getByRole('button').nth(accept ? 1 : 0).click();
    await dialog.waitFor({ state: 'hidden' });
  };

  await page.goto(`${origin}/panel/tools?foreign=keep`);
  await code.filter({ hasText: 'openai/fixture-model' }).waitFor();
  assert.equal(await client.getAttribute('data-value'), 'claude-code');
  assert.equal(await secret.isVisible(), !mobile);
  await shot('connect');
  await client.click();
  await search.waitFor();
  await checkLayout(page, 'client menu');
  const ids = await menu.getByRole('option').evaluateAll(nodes => nodes.map(node => node.dataset.value));
  assert.equal(new Set(ids).size, 14);
  assert.equal(ids.length, 14);
  await search.fill('unmatched-query');
  await menu.getByRole('status').waitFor();
  await search.press('Enter');
  await search.press('Escape');
  await menu.waitFor({ state: 'hidden' });
  await page.waitForFunction(() => document.activeElement?.matches('.tools-client-trigger'));
  assert.equal(await client.getAttribute('data-value'), 'claude-code');
  if (width === 320 && theme === 'light' && language === 'en') {
    for (const id of ids) {
      await selectChoice(client, id);
      await page.locator(`.tools-client-trigger[data-value="${id}"]`).waitFor();
      assert.ok((await code.innerText()).trim());
      await checkLayout(page, id);
    }
  }
  await client.click();
  await search.fill('ChatGPT Desktop');
  await search.press('Enter');
  await code.filter({ hasText: 'model_catalog_url' }).waitFor();
  assert.equal(await client.getAttribute('data-value'), 'codex-desktop');
  await checkLayout(page, 'codex-desktop');
  await settings(true);
  const base = page.getByLabel(local('Router base URL', 'URL dasar router'), { exact: true });
  await base.fill('https://');
  assert.equal(await base.getAttribute('aria-invalid'), 'true');
  assert.equal(await code.count(), 0);
  await base.fill(`${origin}/test-prefix/v1/`);
  await target.fill(manual);
  await secret.fill(key);
  assert.equal(await secret.getAttribute('type'), 'password');
  assert.match(await code.innerText(), /test-prefix\/v1\/codex\/models/);
  assert.equal(await actions.getByRole('button').count(), 1, 'no secret action for TOML');
  await examples.first().press('ArrowRight');
  await code.filter({ hasText: 'STYX_API_KEY=YOUR_STYX_KEY' }).waitFor();
  const current = page.url();
  await selectChoice(client, 'codex-desktop');
  assert.equal(page.url(), current);
  assert.equal(await examples.last().getAttribute('aria-selected'), 'true');
  const copy = actions.getByRole('button').first();
  const withKey = actions.getByRole('button', { name: local('Copy with key', 'Salin dengan kunci'), exact: true });
  await copy.click();
  await withKey.click();
  const cancel = dialog.getByRole('button').first();
  await page.waitForFunction(() => document.activeElement?.matches('.styx-confirmation .btn-ghost'));
  await page.keyboard.press('Tab');
  await page.keyboard.press('Shift+Tab');
  assert.ok(await cancel.evaluate(el => el === document.activeElement && getComputedStyle(el).outlineWidth === '2px'));
  await confirm(false);
  await page.waitForFunction(() => document.activeElement?.matches('.tools-snippet-head button:nth-child(2)'));
  assert.deepEqual(await clipboard(), ['STYX_API_KEY=YOUR_STYX_KEY']);
  await withKey.click();
  await confirm(true);
  assert.equal((await clipboard())[1], `STYX_API_KEY=${key}`);
  await page.evaluate(() => { window.__rejectCopy = true; });
  await copy.click();
  await page.locator('.tools-copy-status').filter({ hasText: local('Clipboard unavailable', 'Papan klip tidak tersedia') }).waitFor();
  await page.evaluate(() => { window.__rejectCopy = false; });
  const probe = page.getByRole('button', { name: local('Test connection', 'Uji koneksi'), exact: true });
  await probe.click();
  await confirm(false);
  assert.deepEqual(requests, []);
  await probe.click();
  assert.match(await dialog.innerText(), /test-prefix\/v1\/responses/);
  assert.ok((await dialog.innerText()).includes(manual));
  assert.match(await dialog.innerText(), local(/real charges/, /biaya nyata/));
  await confirm(true);
  await page.locator('.tools-probe-reply').filter({ hasText: 'fixture reply [REDACTED]' }).waitFor();
  assert.deepEqual(requests, [{ method: 'POST', path: '/test-prefix/v1/responses', auth: true,
    body: { model: manual, input: 'Reply with the word ok.', max_output_tokens: 16, stream: false } }]);
  if (width === 1440 && theme === 'dark' && language === 'en') {
    await probe.click();
    await confirm(true);
    await page.locator('.probe-bad .tools-probe-reply').filter({ hasText: 'fixture error [REDACTED]' }).waitFor();
    assert.equal(requests.length, 2, 'an HTTP 200 with a failed response is not a successful test');
  }
  let confirmed = requests.length;
  await settings(false);
  await client.click();
  await search.fill('AGY');
  assert.equal(await menu.getByRole('option').count(), 2);
  await search.press('ArrowDown');
  await search.press('Enter');
  await code.filter({ hasText: 'agy --no-server' }).waitFor();
  assert.equal(await page.locator('.tools-probe-reply').count(), 0);
  await checkLayout(page, 'antigravity-cli');
  const cliCommand = await code.textContent();
  assert.ok(cliCommand.includes(`AGY_LLM_GATEWAY_URL='${origin}/test-prefix'`));
  assert.ok(cliCommand.includes(`--model '${manual}'`));
  assert.ok(!cliCommand.includes(key));
  assert.equal(await examples.count(), 0);
  assert.equal(await actions.locator('.btn-add').count(), 0);
  assert.equal(await page.locator('.tools-settings .panel-select,.tools-settings textarea').count(), 0);
  await copy.click();
  assert.equal((await clipboard()).at(-1), cliCommand);
  await withKey.click();
  await confirm(false);
  assert.equal((await clipboard()).at(-1), cliCommand);
  await withKey.click();
  await confirm(true);
  assert.ok((await clipboard()).at(-1).includes(`AGY_LLM_GATEWAY_API_KEY='${key}'`));
  await settings(true);
  await target.fill('');
  assert.ok(!(await code.textContent()).includes('--model'), 'do not force the first panel model');
  await target.fill(manual);
  await settings(false);
  await selectChoice(client, 'antigravity-desktop');
  await code.filter({ hasText: 'exec antigravity-app' }).waitFor();
  assert.equal(await withKey.count(), 0);
  const [download] = await Promise.all([page.waitForEvent('download'), actions.locator('.btn-add').click()]);
  assert.equal(download.suggestedFilename(), 'styx-antigravity.sh');
  const script = await readFile(await download.path(), 'utf8');
  assert.equal(script, await code.textContent());
  assert.ok(!script.includes(key));
  assert.match(script, /unset AGY_LLM_GATEWAY_MODELS/);
  await settings(true);
  const picker = page.locator('.tools-settings .panel-select');
  const additional = page.locator('.tools-settings textarea');
  await selectChoice(picker, 'pin');
  const pins = `Team\n${manual}\nTeam`;
  await additional.fill(pins);
  await selectChoice(picker, 'discover');
  await selectChoice(picker, 'pin');
  assert.equal(await additional.inputValue(), pins);
  await examples.last().click();
  await code.filter({ hasText: 'defaultModelId' }).waitFor();
  const policy = JSON.parse(await code.textContent());
  assert.deepEqual(policy.models.list.map(m => m.modelId), [manual, 'Team']);
  assert.equal(policy.gateway.customHeaders['X-Styx-Client'], 'antigravity-desktop');
  assert.ok(!(await code.textContent()).includes(key));
  assert.equal(await actions.getByRole('button').count(), 1);
  await page.goBack();
  await code.filter({ hasText: 'exec antigravity-app' }).waitFor();
  await page.goBack();
  await code.filter({ hasText: 'agy --no-server' }).waitFor();
  assert.equal(await code.textContent(), cliCommand, 'Desktop pins do not change the CLI command');
  await page.goBack();
  await code.filter({ hasText: 'STYX_API_KEY=YOUR_STYX_KEY' }).waitFor();
  assert.equal(await target.inputValue(), manual);
  assert.equal(await secret.inputValue(), key);
  assert.equal(page.url(), current);
  assert.equal(await page.evaluate(() => /sentinel|Exact.Model|test-prefix|unmatched-query/.test(
    location.href + JSON.stringify([localStorage, sessionStorage, history.state]))), false);
  assert.equal(new URL(current).searchParams.get('foreign'), 'keep');
  await settings(false);
  await client.click();
  await search.fill('cowork');
  await search.press('Enter');
  await code.filter({ hasText: 'inferenceGatewayApiKey' }).waitFor();
  await shot('claude-desktop');
  assert.equal(await withKey.count(), 0);
  const discovery = JSON.parse(await code.textContent());
  assert.equal(discovery.inferenceGatewayBaseUrl, `${origin}/test-prefix`);
  assert.equal(discovery.inferenceGatewayApiKey, 'YOUR_STYX_KEY');
  assert.equal(discovery.modelDiscoveryEnabled, true);
  assert.ok(!discovery.inferenceModels);
  await page.locator('.tools-note').filter({ hasText: local(/show the original model ID/, /menampilkan ID model asli/) }).waitFor();
  assert.match(await page.locator('.tools-note').innerText(), local(/do not support provider reviews/, /tidak mendukung peninjauan oleh penyedia/));
  await settings(true);
  assert.equal(await target.inputValue(), '');
  assert.equal(await target.getAttribute('placeholder'), desktopClaude, 'preserves the suggested Claude default');
  await target.click();
  const options = page.locator('.model-suggestions [role=option]');
  await options.first().waitFor();
  assert.deepEqual(await options.locator('code').allTextContents(), [desktopGpt, desktopClaude, desktopCombo, desktopAlias, desktopNoThink]);
  assert.match(await options.filter({ hasText: desktopAlias }).innerText(), /Fixture gateway alias/);
  await options.filter({ hasText: desktopCombo }).click();
  assert.equal(await target.inputValue(), desktopCombo);
  assert.equal(await probe.isEnabled(), true);
  await target.fill('vendor/claude-image');
  assert.equal(await probe.isDisabled(), true);
  await target.fill('invalid,id');
  assert.equal(await probe.isDisabled(), true);
  await target.fill(desktopGpt);
  await options.first().waitFor();
  await target.press('Escape');
  await page.locator('.model-suggestions').waitFor({ state: 'detached' });
  // Earlier clipboard confirmations can cover the probe on a narrow viewport.
  if (mobile) await probe.evaluate(button => button.scrollIntoView({ block: 'center' }));
  await probe.click();
  assert.ok((await dialog.innerText()).includes(desktopGpt));
  assert.doesNotMatch(await dialog.innerText(), /styx-claude-desktop-/);
  await confirm(true);
  await page.locator('.probe-ok .tools-probe-reply').filter({ hasText: 'Messages fixture reply [REDACTED]' }).waitFor();
  assert.equal(await page.locator('.probe-ok code').textContent(), desktopGpt);
  const discoveryProbe = requests.at(-1);
  assert.match(discoveryProbe.body.model, /^styx-claude-desktop-/);
  assert.deepEqual(discoveryProbe, { method: 'POST', path: '/test-prefix/v1/messages', auth: true,
    body: { model: discoveryProbe.body.model, messages: [{ role: 'user', content: 'Reply with the word ok.' }], max_tokens: 32, stream: false } });
  confirmed++;
  const claudeID = 'private/Org/claude-opus-4-6';
  const source = page.getByRole('combobox', { name: local('Credential source', 'Sumber kredensial') });
  const claudePicker = page.getByRole('combobox', { name: local('Claude Desktop model picker', 'Pilihan model Claude Desktop') });
  await selectChoice(claudePicker, 'pin');
  assert.equal(await additional.inputValue(), '', 'Antigravity draft stays separate');
  for (const invalid of ['vendor/claude-image', 'invalid,id']) {
    await additional.fill(invalid);
    assert.equal(await code.count(), 0);
    assert.equal(await probe.isDisabled(), true);
  }
  await additional.fill([desktopGemini, claudeID, desktopAlias, desktopCombo, desktopGpt].join('\n'));
  await selectChoice(source, 'keyring');
  await settings(false);
  await checkLayout(page, 'claude-keyring');
  const [profile] = await Promise.all([page.waitForEvent('download'), actions.getByRole('button', { name: local('Download JSON', 'Unduh JSON') }).click()]);
  assert.equal(profile.suggestedFilename(), 'styx-claude-desktop.json');
  const raw = await readFile(await profile.path(), 'utf8');
  assert.equal(raw, await code.textContent());
  assert.ok(!raw.includes(key));
  const pinned = JSON.parse(raw);
  assert.equal(pinned.modelDiscoveryEnabled, false);
  assert.deepEqual(pinned.inferenceModels.map(({ name, labelOverride }) => labelOverride ?? name),
    [desktopGpt, desktopGemini, claudeID, desktopAlias, desktopCombo]);
  assert.deepEqual(pinned.inferenceModels[2], { name: claudeID });
  const translated = pinned.inferenceModels.filter(entry => entry.name !== claudeID);
  assert.equal(new Set(translated.map(entry => entry.name)).size, translated.length);
  for (const entry of translated) {
    assert.deepEqual(Object.keys(entry).sort(), ['labelOverride', 'name']);
    assert.match(entry.name, /^styx-claude-desktop-/);
  }
  await examples.last().click();
  await code.filter({ hasText: 'secret-tool store' }).waitFor();
  await copy.click();
  assert.ok(!(await clipboard()).at(-1).includes(key));
  assert.equal(await actions.getByRole('button').count(), 1);
  await settings(true);
  await probe.click();
  assert.match(await dialog.innerText(), /test-prefix\/v1\/messages/);
  assert.ok((await dialog.innerText()).includes(desktopGpt));
  assert.ok(!(await dialog.innerText()).includes(pinned.inferenceModels[0].name));
  await confirm(false);
  assert.equal(requests.length, confirmed);
  await probe.click();
  await confirm(true);
  await page.locator('.probe-ok .tools-probe-reply').filter({ hasText: 'Messages fixture reply [REDACTED]' }).waitFor();
  assert.deepEqual(requests.at(-1), discoveryProbe);
  assert.equal(requests.at(-1).body.model, pinned.inferenceModels[0].name);
  confirmed++;
  if (width === 1440 && theme === 'dark' && language === 'en') {
    await probe.click();
    await confirm(true);
    await page.locator('.probe-bad .tools-probe-reply').filter({ hasText: 'denied [REDACTED]' }).waitFor();
    confirmed++;
  }
  await selectChoice(source, 'static');
  await code.filter({ hasText: 'YOUR_STYX_KEY' }).waitFor();
  assert.equal(await page.locator('.tools-probe-reply').count(), 0);
  assert.equal(await page.evaluate(() => /sentinel|private|test-prefix|cowork/.test(
    location.href + JSON.stringify([localStorage, sessionStorage, history.state]))), false);
  await selectChoice(client, 'antigravity-desktop');
  await code.filter({ hasText: 'exec antigravity-app' }).waitFor();
  assert.equal(await additional.inputValue(), pins);
  assert.equal(await target.inputValue(), manual);
  await selectChoice(client, 'codex-desktop');
  await code.filter({ hasText: 'model_catalog_url' }).waitFor();
  await examples.last().click();
  await code.filter({ hasText: 'STYX_API_KEY=YOUR_STYX_KEY' }).waitFor();
  await page.reload();
  await code.filter({ hasText: 'STYX_API_KEY=YOUR_STYX_KEY' }).waitFor();
  assert.equal(await secret.inputValue(), '');
  assert.equal(await client.getAttribute('data-value'), 'codex-desktop');
  await page.getByRole('tab', { name: local('Network', 'Jaringan'), exact: true }).click();
  await page.locator('.tools-network').waitFor();
  assert.equal(await secret.count(), 0);
  await shot('network');
  await settings(true);
  const tunnel = page.locator('.tools-choice .panel-select');
  const fields = page.locator('.tools-network input');
  for (const [i, value] of ['30200', 'alice@host.example', '2222', '20128'].entries()) await fields.nth(i).fill(value);
  assert.match(await code.innerText(), /-p 2222.*-L 127.0.0.1:30200:127.0.0.1:20128 alice@host.example/);
  await settings(false);
  for (const mode of ['local', 'cloudflared', 'tailscale', 'caddy', 'ssh']) {
    await selectChoice(tunnel, mode);
    await page.locator(`.tools-choice [data-value="${mode}"]`).waitFor();
    await checkLayout(page, mode);
  }
  await examples.last().click();
  await code.filter({ hasText: 'LocalForward 127.0.0.1:30200 127.0.0.1:20128' }).waitFor();
  await settings(true);
  await page.locator('.tools-apply-base button').click();
  await code.filter({ hasText: '127.0.0.1:30200/v1/codex/models' }).waitFor();
  await page.getByRole('tab', { name: local('API reference', 'Referensi API'), exact: true }).click();
  const filter = page.locator('.tools-reference input');
  await filter.fill('Claude Desktop');
  assert.deepEqual(await page.locator('.tools-reference summary strong').allTextContents(), ['/v1/messages', '/v1/models']);
  await filter.fill('codex');
  assert.equal(await page.locator('.tools-reference details').count(), 2);
  await filter.fill('messages');
  await page.locator('.tools-reference summary').click();
  const detail = page.locator('.tools-endpoint-detail');
  assert.match(await detail.innerText(), /anthropic-version/);
  assert.match(await detail.innerText(), /Authorization: Bearer/);
  await detail.getByRole('button').click();
  assert.deepEqual(await clipboard(), ['http://127.0.0.1:30200/v1/messages']);
  await shot('reference');
  assert.equal(requests.length, confirmed);
  assert.deepEqual(errors, []);
  await page.close();
  results.push({ width, theme, language, pass: true, explicitSyntheticRequests: requests.length });
  console.log('PASS', width, theme, language);
}

try {
  for (const width of [320, 360, 390, 1440]) {
    for (const theme of ['light', 'dark']) for (const language of ['en', 'id']) await exercise(width, theme, language);
  }
  await writeFile(`${out}/results.json`, JSON.stringify(results, null, 2));
} finally { await browser.close(); }
