import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { Quota } from "../src/pages/Quota.tsx";

function renderQuota(initialEntry: string) {
  return renderToStaticMarkup(
    <MemoryRouter initialEntries={[initialEntry]}>
      <Quota />
    </MemoryRouter>
  );
}

test("Quota uses standard workspace .tabs/.tab chrome matching Activity and Models", () => {
  const accountsHtml = renderQuota("/quota");
  expect(accountsHtml).toContain('class="tabs quota-workspace-tabs" role="tablist" aria-label="Quota workspaces"');
  expect(accountsHtml).toContain('role="tab"');
  expect(accountsHtml).toContain('class="tab active"');
  expect(accountsHtml).toContain(">Account Quota</button>");
  expect(accountsHtml).toContain(">Shared Pools</button>");
  expect(accountsHtml).toContain('role="tabpanel"');
  expect(accountsHtml).not.toContain("rt-TabsList");
  expect(accountsHtml).not.toContain("rt-TabsTrigger");

  const poolsHtml = renderQuota("/quota?tab=pools");
  expect(poolsHtml).toContain('class="tab active" aria-selected="true" aria-controls="quota-panel-pools" tabindex="0">Shared Pools');
  expect(poolsHtml).toContain('class="tab" aria-selected="false" aria-controls="quota-panel-accounts" tabindex="-1">Account Quota');
});
