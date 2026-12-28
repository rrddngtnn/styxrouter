import "./helpers/test-secrets";
import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { join } from "node:path";
import { startTestServer } from "./helpers/start-test-server";
import { stopTestProcess } from "./helpers/stop-test-process";
import { selectChoice } from "../../panel/tests/panel-select.browser.mjs";

// Exercise the production panel against the real admin routes, with outbound fetch fenced.
test.skipIf(!process.env.PLAYWRIGHT_MODULE || !process.env.CHROMIUM_PATH)("panel: account order, inheritance, filtered trace and policy reloads", async () => {
  const { chromium } = await import(process.env.PLAYWRIGHT_MODULE!);
  const password = "routing-panel-test-only";
  const { proc, base } = await startTestServer(process.execPath, {
    cwd: join(import.meta.dir, ".."), env: { ...process.env, INITIAL_PASSWORD: password },
  }, new URL("./helpers/provider-model-probe-server.ts", import.meta.url));
  let browser;
  try {
    browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, headless: true,
      env: { ...process.env, TMPDIR: process.env.STYX_BROWSER_TMPDIR || process.env.TMPDIR! }, args: ["--no-sandbox"] });
    const page = await browser.newPage({ viewport: { width: 1360, height: 920 }, reducedMotion: "reduce", serviceWorkers: "block" });
    page.setDefaultTimeout(8000);
    const errors: string[] = [];
    page.on("pageerror", err => errors.push(err.message));
    const events = Array.from({ length: 1000 }, (_, i) => ({ time: Date.now() - i, kind: "selection", provider: "synthetic-provider", account: "synthetic-account", reason: i < 2 ? "quotaPolicy" : "selected" }));
    let evictReason = false;
    await page.route("**/*", route => {
      const url = new URL(route.request().url());
      if (url.origin !== base) return route.abort();
      if (url.pathname === "/api/routing/trace") return route.fulfill({ json: { events: evictReason ? events.slice(2) : events } });
      return route.continue();
    });
    const http = page.request;
    expect((await http.post(`${base}/api/auth/login`, { data: { password } })).status()).toBe(200);
    expect((await http.patch(`${base}/api/settings`, { data: { fallbackStrategy: "priority" } })).status()).toBe(200);
    const nodeRes = await http.post(`${base}/api/provider-nodes`, { data: { type: "openai-compatible", name: "Example", prefix: "example-route", apiType: "chat", baseUrl: "https://example.invalid/v1" } });
    const provider = (await nodeRes.json()).node.id;
    for (const name of ["Zulu", "Alpha", "Delta"]) {
      const created = await http.post(`${base}/api/connections`, { data: { name, provider, apiKey: `fixture-only-${name}` } });
      expect(created.status()).toBe(201);
    }
    // A legacy gap is visible before repair. Cancelling the confirmation must
    // never mutate the database, even when an account search hides that row.
    // The admin API renumbers ranks to 1..n, so only a direct write can leave a gap.
    const fixtureDb = new Database(`${process.env.STYX_DATA_DIR}/storage.sqlite`);
    try {
      // Bun 1.4.3 counts trigger writes in run().changes, so count the returned rows.
      expect(fixtureDb.query("UPDATE provider_connections SET priority=17 WHERE provider=? AND name='Delta' RETURNING id").all(provider)).toHaveLength(1);
    } finally { fixtureDb.close(); }
    const discovery: string[] = [];
    page.on("request", request => { if (request.url().includes("sync-models")) discovery.push(request.url()); });
    const goto = (path: string) => page.goto(`${base}/panel/${path}`);
    await goto(`providers/${provider}?tab=custom`);
    const rows = page.locator(".accounts tbody tr");
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    const order = () => rows.locator(".table-identity").allTextContents();
    await rows.nth(2).waitFor();
    expect(await order()).toEqual(["Zulu", "Alpha", "Delta"]);
    const healthUrl = `${base}/api/providers/${provider}/order-health`;
    await page.getByLabel("Search accounts", { exact: true }).fill("Alpha");
    await page.getByText("Preview priority changes", { exact: true }).click();
    const preview = page.locator(".account-order-status li");
    expect(await preview.textContent()).toContain("Delta");
    expect(await preview.textContent()).toContain("#17 → #3");
    const confirm = page.getByRole("dialog", { name: "Repair priorities?" });
    await button("Repair priorities").click();
    await confirm.getByRole("button", { name: "Cancel" }).click();
    expect((await (await http.get(healthUrl)).json()).changes).toBe(1);
    await button("Repair priorities").click();
    const repaired = page.waitForResponse(r => r.url() === `${healthUrl}/repair` && r.request().method() === "POST");
    await confirm.getByRole("button", { name: "Repair priorities" }).click();
    expect((await repaired).status()).toBe(200);
    await page.locator(".account-order-status").waitFor({ state: "hidden" });
    expect((await (await http.get(healthUrl)).json()).healthy).toBe(true);
    await button("Clear search").click();
    await rows.nth(2).waitFor();
    expect(await order()).toEqual(["Zulu", "Alpha", "Delta"]);
    await rows.first().getByRole("button", { name: "Move down", exact: true }).click();
    await rows.first().filter({ hasText: "Alpha" }).waitFor();
    await page.getByLabel("Search accounts", { exact: true }).fill("Delta");
    await button("More actions for Delta").click();
    await page.getByRole("menuitem", { name: "Move to top" }).click();
    await button("Set priority for Delta").filter({ hasText: "#1" }).waitFor();
    await button("Clear search").click();
    expect(await order()).toEqual(["Delta", "Alpha", "Zulu"]);
    await button("More actions for Delta").click();
    await page.getByRole("menuitem", { name: "Model availability" }).click();
    const availability = page.getByRole("dialog", { name: "Model availability" });
    await availability.getByRole("combobox").waitFor();
    await availability.getByRole("button", { name: "Close modal" }).click();
    await availability.waitFor({ state: "hidden" });
    expect(discovery).toEqual([]);
    await button("Set priority for Delta").click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("spinbutton").fill("3");
    await dialog.getByRole("button", { name: "Save changes" }).click();
    await rows.last().filter({ hasText: "Delta" }).waitFor();
    const strategy = page.locator(".account-strategy").getByRole("combobox");
    await selectChoice(strategy, "round-robin");
    await page.getByLabel("Sticky limit", { exact: true }).fill("7");
    await button("Save strategy").click();
    await page.locator(".account-strategy small").filter({ hasText: "Provider override" }).waitFor();
    await goto("routing");
    await page.getByRole("tab", { name: "Failover & Aliases" }).click();
    await page.locator(".provider-overrides a").filter({ hasText: "round-robin" }).click();
    await button("Use global settings").click();
    await button("Save strategy").click();
    await page.locator(".account-strategy small").filter({ hasText: "priority · Global" }).waitFor();
    expect((await (await http.get(`${base}/api/settings`)).json()).providerStrategies).toEqual({});
    const noOverflow = async () => expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBe(0);
    const settings = async () => (await http.get(`${base}/api/settings`)).json();
    const banner = page.locator(".settings-conflict");
    const retries = page.getByLabel("Request retries (0–10)");
    const retrySeconds = page.getByLabel("Max retry sec (0–300)");
    const savePolicies = button("Save routing policies");
    const settled = () => page.waitForResponse(r => r.url() === `${base}/api/settings` && r.request().method() === "GET");
    await goto("routing");
    await page.getByRole("tab", { name: "Failover & Aliases" }).click();
    await retries.fill("4");
    let reread = settled();
    await savePolicies.click();
    await reread;
    await page.locator("button:enabled", { hasText: "Save routing policies" }).waitFor();
    expect(await banner.count()).toBe(0);
    expect((await settings()).requestRetry).toBe(4);
    await retries.fill("7");
    expect((await http.patch(`${base}/api/settings`, { data: { maxRetryIntervalSec: 90 } })).status()).toBe(200);
    reread = settled();
    await savePolicies.click();
    await reread;
    await banner.waitFor();
    expect(await savePolicies.isDisabled()).toBe(true);
    expect(await retries.inputValue()).toBe("7");
    expect((await settings()).requestRetry).toBe(4);
    await page.setViewportSize({ width: 320, height: 920 });
    await noOverflow();
    expect(await banner.evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0);
    await button("Keep my draft and merge with saved").click();
    await banner.waitFor({ state: "hidden" });
    expect(await retrySeconds.inputValue()).toBe("90");
    reread = settled();
    await savePolicies.click();
    await reread;
    expect(await settings()).toMatchObject({ requestRetry: 7, maxRetryIntervalSec: 90 });
    expect(await banner.count()).toBe(0);
    await page.setViewportSize({ width: 1360, height: 920 });
    const speed = { enabled: false, supportedModels: ["gpt-5.5"] };
    expect((await http.patch(`${base}/api/settings`, { data: { codexServiceTier: speed } })).status()).toBe(200);
    await goto("models");
    await page.getByRole("tab", { name: "Thinking & Modality Defaults" }).click();
    await page.getByLabel("Override Codex speed (Fast mode)").check();
    await page.getByRole("combobox", { name: "Codex speed", exact: true }).click();
    await page.getByRole("option", { name: "Fast", exact: true }).click();
    reread = settled();
    await button("Save AI & modality defaults").click();
    await reread;
    expect((await settings()).codexServiceTier).toEqual({ enabled: true, tier: "priority", supportedModels: ["gpt-5.5"] });
    for (const [language, theme, width] of [["en", "dark", 1360], ["id", "light", 320]] as const) {
      const id = language === "id";
      await page.evaluate(prefs => localStorage.setItem("styx-panel-preferences", JSON.stringify(prefs)), { theme, language });
      await page.setViewportSize({ width, height: 920 });
      evictReason = false;
      await goto(`providers/${provider}?tab=custom`);
      await rows.nth(2).waitFor();
      expect(await strategy.getAttribute("data-value")).toBe("");
      await button(id ? "Atur prioritas untuk Alpha" : "Set priority for Alpha").click();
      expect(await dialog.getByRole("spinbutton").inputValue()).toBe("1");
      await noOverflow();
      await dialog.getByRole("button", { name: id ? "Batal" : "Cancel" }).click();
      await dialog.waitFor({ state: "hidden" });
      await noOverflow();
      await goto("routing");
      await page.getByRole("tab", { name: id ? "Jejak keputusan" : "Decision Trace" }).click();
      const filter = page.getByLabel(id ? "Filter jejak menurut alasan" : "Filter trace by reason");
      await filter.filter({hasText: id ? "Semua alasan (1000)" : "All reasons (1000)"}).waitFor();
      expect(await filter.evaluate(el => getComputedStyle(el).borderRadius)).toBe("6px");
      await selectChoice(filter, "quotaPolicy");
      await page.locator(".settings-card tbody tr").nth(1).waitFor();
      expect(await page.locator(".settings-card tbody tr").count()).toBe(2);
      evictReason = true;
      await button(id ? "Muat ulang" : "Refresh").click();
      await filter.filter({hasText: "quotaPolicy (0)"}).waitFor();
      expect(await filter.getAttribute("data-value")).toBe("quotaPolicy");
      expect(await page.locator(".settings-card tbody tr").count()).toBe(0);
      await selectChoice(filter, "all");
      await page.locator(".settings-card tbody tr").nth(99).waitFor();
      expect(await page.locator(".settings-card tbody tr").count()).toBe(100);
      await noOverflow();
      await goto("connection-policy?tab=error-rules");
      const heading = page.locator(".section-heading:visible");
      const reload = heading.getByRole("button", { name: id ? "Muat ulang aturan" : "Reload rules" });
      await reload.waitFor();
      const text = page.locator("textarea:visible");
      const draft = "glm | 400 | sample | model | quota_exhausted | 300";
      await text.fill(draft);
      const response = page.waitForResponse(r => r.url() === `${base}/api/settings`);
      await reload.click();
      await response;
      expect(await text.inputValue()).toBe(draft);
      expect(await reload.evaluate(el => el.getBoundingClientRect().right <= window.innerWidth)).toBe(true);
      await noOverflow();
      if (!id) {
        const data = { providerErrorRules: { glm: [{ status: 429, match: "elsewhere", scope: "model" }] } };
        expect((await http.patch(`${base}/api/settings`, { data })).status()).toBe(200);
        await reload.click();
        await button("Use saved rules").waitFor();
        expect(await button("Save error rules").isDisabled()).toBe(true);
        expect(await text.inputValue()).toBe(draft);
        await button("Use saved rules").click();
        expect(await text.inputValue()).toContain("elsewhere");
      }
    }
    expect(errors).toEqual([]);
  } finally {
    await browser?.close();
    await stopTestProcess(proc);
  }
}, 90_000);
