import { DropdownMenu } from "@radix-ui/themes";
import { diagnosticText, errorTitle } from "../components/InferenceSummary.tsx";
import { useTranslator } from "../lib/useTranslator.ts";
import { useConfirmation } from "../components/ConfirmationDialog";
import { ReadFreshness } from "../components/OperationalUI";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { ArrowLeft, KeyRound, Layers, LayoutGrid, Link2, List, Plus, Settings2, Trash2 } from "lucide-react";
import { MoveButtons, ReloadButton } from "../components/PanelControls.tsx";
import { type AccountRouting, type OrderHealth, OrderStatus, PriorityMenu, PriorityDialog, ProviderStrategy } from "../components/AccountRouting.tsx";
import { toast } from "sonner";
import { usePreferences } from "../lib/preferences.tsx";
import {
  accountsForProvider,
  changedPriorities,
  filterProviderAccounts,
  formatCredentialExpiryHint,
  normalizeAccountAuthBucket,
  resolveProviderTarget,
  runBulk,
  selectedAccounts,
  updateVisibleAccountSelection,
  type AccountTab,
  type BulkAction,
  type BulkResult,
} from "../lib/account-management.ts";
import { api, ApiError, type JsonValue } from "../lib/api.ts";
import { Modal, useAction } from "../lib/actions.tsx";
import { DASH } from "../lib/format.ts";
import { useFetch } from "../lib/useFetch.ts";
import { EmptyState, LoadingState } from "../components/PageStates.tsx";
import { ProviderIcon } from "../components/ProviderIcon.tsx";
import { AccountModelTest } from "../components/AccountModelTest.tsx";
import { AccountAvailability } from "../components/AccountAvailability.tsx";
import { TableScroll } from "../components/TableScroll.tsx";
import "./providers.css";
import { filterProviders } from "../lib/provider-search.ts";
import { OAuthConnect, type FlowType } from "./OAuthConnect.tsx";
import { ProviderModels } from "./ProviderModels.tsx";
import { ProviderImport } from "./ProviderImport.tsx";
import { LegacyPolicyRedirect } from "./ConnectionPolicy.tsx";
import { legacyPolicyLocation } from "../lib/connection-policy.ts";
import "./provider-workspace.css";

interface Provider {
  id: string;
  name?: string;
  enabled?: boolean;
  healthy?: boolean;
  accounts?: number;
  activeAccounts?: number;
  authType?: "oauth" | "apikey" | "none" | string;
  authModes?: string[];
  vendor?: string;
}

interface ProvidersResponse {
  providers?: Provider[];
  accountRouting?: AccountRouting;
}

// Expiry alone is not evidence of refresh capability or a scheduled refresh.
export function CredentialExpiryHint({ expiresAt }: { expiresAt?: string | null }) {
  const tr = useTranslator();
  const hint = formatCredentialExpiryHint(expiresAt, Date.now(), tr);
  return hint ? <> · {hint}</> : null;
}

interface Account {
  priority?: number | null;
  modelDiscoveryEligible?: boolean;
  id: string;
  provider: string;
  name: string | null;
  authType?: string;
  tags?: string[];
  excludedModels?: string[];
  tokenExpiresAt?: string | null;
  rateLimitedUntil?: string | null;
  isActive: boolean;
  testStatus: string | null;
  lastError: string | null;
  backoffLevel: number;
}

interface Node {
  id: string;
  type: string;
  name: string;
  prefix: string | null;
  apiType: string | null;
  baseUrl: string | null;
  chatPath: string | null;
  modelsPath: string | null;
  customHeaders: Record<string, string> | null;
  createdAt: string | null;
}

type Tab = "oauth" | "apikey" | "custom";

const API_TYPES = ["chat", "responses", "embeddings", "rerank", "audio-transcriptions", "audio-speech", "images-generations"] as const;
const blankNode = { type: "openai-compatible", name: "", prefix: "", apiType: "chat", baseUrl: "", chatPath: "", modelsPath: "" };

export function Providers() {
  const location = useLocation();
  return legacyPolicyLocation(location.search, location.hash) ? <LegacyPolicyRedirect /> : <ProviderCatalog />;
}

function ProviderCatalog() {
  const tr = useTranslator();
  const [searchParams, setSearchParams] = useSearchParams();
  const initialTab = searchParams.get("tab");
  const tab: Tab =
    initialTab === "apikey" || initialTab === "custom"
      ? initialTab
      : "oauth";
  const setTab = (next: Tab) => setSearchParams({ tab: next }, { replace: true });

  const state = useFetch<ProvidersResponse>("/api/providers");
  const accountsState = useFetch<{ connections?: Account[] }>("/api/connections");
  const nodesState = useFetch<{ nodes?: Node[] }>("/api/provider-nodes");
  const [editingNode, setEditingNode] = useState<"new" | null>(null);
  const navigate = useNavigate();
  const createConfirmation = useConfirmation();
  const createDirty = useRef(false);
  const reviewingCreate = useRef(false);
  const createSubmitting = useRef(false);
  const cancelCreate = async () => {
    if (reviewingCreate.current || createSubmitting.current) return;
    reviewingCreate.current = true;
    try {
      if (createDirty.current && !await createConfirmation.confirm({
        title: tr("Discard unsaved changes?"),
        description: tr("Unsaved provider settings will be lost."),
        resource: tr("Custom provider settings"),
        action: tr("Discard changes"),
        danger: true,
      })) return;
      if (createSubmitting.current) return;
      createDirty.current = false;
      setEditingNode(null);
    } finally {
      reviewingCreate.current = false;
    }
  };
  const [search, setSearch] = useState("");
  const { providerView, setProviderView } = usePreferences();

  const providers = state.status === "ok" ? state.data.providers ?? [] : [];
  const accounts = accountsState.status === "ok" ? accountsState.data.connections ?? [] : [];
  const nodes = nodesState.status === "ok" ? nodesState.data.nodes ?? [] : [];
  const refresh = () => {
    state.reload();
    accountsState.reload();
    nodesState.reload();
  };

  const { oauthList, apikeyList, vendorCounts } = useMemo(() => {
    const oauth: Provider[] = [];
    const apikey: Provider[] = [];
    const vendors: Record<string, number> = {};
    for (const p of providers) {
      const modes = p.authModes ?? (p.authType ? [p.authType] : []);
      if (modes.includes("oauth")) oauth.push(p);
      if (modes.includes("apikey")) apikey.push(p);
      if (p.vendor) vendors[p.vendor] = (vendors[p.vendor] ?? 0) + 1;
    }
    return {
      oauthList: oauth.sort(cmp),
      apikeyList: apikey.sort(cmp),
      vendorCounts: vendors,
    };
  }, [providers]);

  const counts = useMemo(() => {
    const c: Record<string, { total: number; active: number }> = {};
    for (const a of accounts) {
      if (tab !== "custom" && normalizeAccountAuthBucket(a.authType) !== tab) continue;
      const slot = c[a.provider] ?? { total: 0, active: 0 };
      slot.total += 1;
      if (a.isActive && a.testStatus === "active") slot.active += 1;
      c[a.provider] = slot;
    }
    return c;
  }, [accounts, tab]);

  const list = filterProviders(tab === "oauth" ? oauthList : apikeyList, search);
  const filteredNodes = filterProviders(nodes, search);
  return (
    <div className="page">
      {createConfirmation.dialog}
      <h1>{tr("Providers")}</h1>
      <p className="muted">{tr("Select any provider card to open its dedicated page — connect OAuth accounts, add or bulk-import API keys, and run bulk actions on that provider’s accounts.")}</p>

      {state.status === "loading" && <LoadingState label={tr("Loading providers")} />}
      {state.status === "error" && <p className="bad">{tr(state.error.message)}</p>}

      {state.status === "ok" && (
        <>
          <div className="tabs" role="tablist">
            <button
              role="tab"
              aria-selected={tab === "oauth"}
              className={tab === "oauth" ? "tab active" : "tab"}
              onClick={() => setTab("oauth")}
            >{tr("OAuth Logins")}<span className="tab-count">{oauthList.length}</span>
            </button>
            <button
              role="tab"
              aria-selected={tab === "apikey"}
              className={tab === "apikey" ? "tab active" : "tab"}
              onClick={() => setTab("apikey")}
            >{tr("API Keys")}<span className="tab-count">{apikeyList.length}</span>
            </button>
            <button
              role="tab"
              aria-selected={tab === "custom"}
              className={tab === "custom" ? "tab active" : "tab"}
              onClick={() => setTab("custom")}
            >{tr("Custom Providers")}<span className="tab-count">{nodes.length}</span>
            </button>
          </div>

          <>
          <div className="panel-provider-search">
            <label>{tr("Search providers")}<input type="search" aria-label={tr("Search providers")} placeholder={tr("Search providers")}
                value={search} onChange={(event) => setSearch(event.target.value)} />
            </label>
            {search && <button type="button" className="btn-ghost" onClick={() => setSearch("")}>{tr("Clear search")}</button>}
            <small className="muted provider-result-count" role="status">{tab === "custom" ? filteredNodes.length : list.length} {tr("results")}</small>
            <div className="view-toggle" role="group" aria-label={tr("Provider layout")}>
              <button
                type="button"
                className={providerView === "cards" ? "view-toggle-btn active" : "view-toggle-btn"}
                aria-pressed={providerView === "cards"}
                aria-label={tr("Card layout")}
                title={tr("Card layout")}
                onClick={() => setProviderView("cards")}
              >
                <LayoutGrid size={16} aria-hidden="true" />
              </button>
              <button
                type="button"
                className={providerView === "rows" ? "view-toggle-btn active" : "view-toggle-btn"}
                aria-pressed={providerView === "rows"}
                aria-label={tr("Row layout")}
                title={tr("Row layout")}
                onClick={() => setProviderView("rows")}
              >
                <List size={16} aria-hidden="true" />
              </button>
            </div>
          </div>
          {tab !== "custom" ? (
            <div className={providerView === "rows" ? "provider-grid provider-grid-rows" : "provider-grid"}>
              {list.map((p) => (
                <ProviderCard
                  key={p.id + "-" + tab}
                  provider={p}
                  tab={tab as "oauth" | "apikey"}
                  view={providerView}
                  accounts={accountsState.status === "ok" ? counts[p.id]?.total ?? 0 : null}
                  activeAccounts={counts[p.id]?.active ?? 0}
                />
              ))}
              {list.length === 0 && <EmptyState title={search.trim() ? tr("No matching providers") : tr("No providers in this category")}
                description={search.trim() ? tr("Try another ID, name or vendor.") : tr("Select another authentication category.")}
                action={search.trim() ? <button type="button" className="btn-ghost" onClick={() => setSearch("")}>{tr("Clear search")}</button> : undefined} />}
            </div>
          ) : (
            <section>
              <p className="muted">{tr("OpenAI- or Anthropic-compatible endpoints routed through their own prefix (e.g.")}<code>muse/model</code>{tr("). Click a custom provider card to manage its endpoint and attached API keys.")}</p>
              <div className="toolbar">
                <button type="button" className="btn-add" onClick={() => setEditingNode("new")}>
                  <Plus size={14} />
                  <span>{tr("New custom provider")}</span>
                </button>
              </div>
              <Modal
                open={editingNode === "new"}
                onOpenChange={(open) => {
                  if (!open) cancelCreate();
                }}
                title={tr("New custom provider")}
                description={tr("Register an OpenAI- or Anthropic-compatible upstream endpoint under its own routing prefix.")}
              >
                {editingNode === "new" && <NodeForm
                  onDirtyChange={(dirty) => { createDirty.current = dirty; }}
                  onSubmittingChange={(submitting) => { createSubmitting.current = submitting; }}
                  onCancel={cancelCreate}
                  onDone={(node, addKey) => {
                    createDirty.current = false;
                    setEditingNode(null);
                    refresh();
                    if (node && addKey) navigate(`/providers/${encodeURIComponent(node.id)}?tab=custom`, { state: { createdNode: { ...node, customHeaders: null }, addKeyFor: node.id } });
                  }}
                />}
              </Modal>
              <div className={providerView === "rows" ? "provider-grid provider-grid-rows" : "provider-grid"}>
                {filteredNodes.map((n) => (
                  <CustomNodeCard
                    key={n.id}
                    node={n}
                    view={providerView}
                    accounts={accountsState.status === "ok" ? counts[n.id]?.total ?? 0 : null}
                    activeAccounts={counts[n.id]?.active ?? 0}
                  />
                ))}
                {nodesState.status === "loading" && <LoadingState label={tr("Loading custom providers")} />}
                {nodesState.status === "error" && <p className="bad" role="alert">{tr(nodesState.error.message)}</p>}
                {nodesState.status === "ok" && filteredNodes.length === 0 && editingNode === null && <EmptyState
                  title={search.trim() ? tr("No matching custom providers") : tr("No custom providers")}
                  description={search.trim() ? tr("Try another name, ID or prefix.") : tr("Add an OpenAI- or Anthropic-compatible endpoint to route models through your own prefix.")}
                  action={search.trim() ? <button type="button" className="btn-ghost" onClick={() => setSearch("")}>{tr("Clear search")}</button>
                    : <button type="button" className="btn-add" onClick={() => setEditingNode("new")}>{tr("New custom provider")}</button>} />}
              </div>
            </section>
          )}

          {Object.keys(vendorCounts).length > 0 && (
            <section className="vendor-summary">
              <h3>{tr("Grouped by vendor")}</h3>
              <ul className="vendor-list">
                {Object.entries(vendorCounts)
                  .sort(([a], [b]) => a.localeCompare(b))
                  .map(([vendor, count]) => (
                    <li key={vendor}>
                      <span className="vendor-badge">{vendor}</span>
                      <span className="vendor-count">{count}</span>
                    </li>
                  ))}
              </ul>
            </section>
          )}
          </>
        </>
      )}
    </div>
  );
}

interface CardProps {
  provider: Provider;
  tab: Tab;
  view?: "cards" | "rows";
  accounts: number | null;
  activeAccounts: number;
}

function AccountSummary({ accounts, activeAccounts }: { accounts: number | null; activeAccounts: number }) {
  const tr = useTranslator();
  if (accounts === null) return <span className="muted">{tr("Data unavailable")}</span>;
  if (accounts === 0) return <span className="muted">{tr("0 accounts")}</span>;
  return <span className="muted" title={tr("Accounts whose last check passed, out of all accounts for this provider")}>
    {tr("{0}/{1} accounts passed last check", {0: String(activeAccounts), 1: String(accounts)})}
  </span>;
}

export function ProviderCard({ provider, tab, view = "cards", accounts, activeAccounts }: CardProps) {
  const tr = useTranslator();
  const name = provider.name ?? provider.id;
  const href = `/providers/${encodeURIComponent(provider.id)}?tab=${tab}`;
  return <article className={`provider-card identity-card${view === "rows" ? " provider-card-row" : ""}`}>
    <Link to={href} className="provider-card-main">
      <ProviderIcon providerId={provider.id} label={name} />
      <div className="provider-card-info">
        <div className="provider-name">{name}</div>
        <div className="provider-meta">
          <AccountSummary accounts={accounts} activeAccounts={activeAccounts} />
          <span className="auth-type">{tab === "oauth" ? "oauth" : "apikey"}</span>
          <code className="provider-id">{provider.id}</code>
          {provider.vendor && <span className="vendor-badge">{provider.vendor}</span>}
        </div>
      </div>
    </Link>
    <footer><Link to={href} className="btn-add provider-card-action" aria-label={`${accounts !== null && accounts > 0 ? tr("Manage") : accounts === 0 ? tr("Connect") : tr("Manage")} ${name}`}>
      {accounts !== null && accounts > 0 ? tr("Manage ({0})", {0: String(accounts)}) : accounts === 0 ? tr("Connect") : tr("Manage")}
    </Link></footer>
  </article>;
}

export function CustomNodeCard({ node, view, accounts, activeAccounts }: {
  node: Node; view: "cards" | "rows"; accounts: number | null; activeAccounts: number;
}) {
  const tr = useTranslator();
  const href = `/providers/${encodeURIComponent(node.id)}?tab=custom`;
  return <article className={`provider-card identity-card${view === "rows" ? " provider-card-row" : ""}`}>
    <Link to={href} className="provider-card-main">
      <ProviderIcon providerId={`custom:${node.id}`} label={node.name} />
      <div className="provider-card-info">
        <div className="provider-name">{node.name}</div>
        <div className="provider-meta">
          {accounts === 0 ? <span className="muted">{tr("No accounts connected")}</span> : <AccountSummary accounts={accounts} activeAccounts={activeAccounts} />}
          <span className="auth-type">{node.apiType ?? "chat"}</span>
          <code className="provider-id">{node.prefix ? `${node.prefix}/*` : node.id.slice(0, 18)}</code>
          <span className="vendor-badge">{node.type.replace("-compatible", "")}</span>
        </div>
        <div className="muted provider-endpoint">{node.baseUrl ?? DASH}</div>
      </div>
    </Link>
    <footer><Link to={href} state={accounts === 0 ? { createdNode: { ...node, customHeaders: null }, addKeyFor: node.id } : undefined} className="btn-add provider-card-action" aria-label={`${accounts === 0 ? tr("Add API key") : tr("Manage")} ${node.name}`}>
      {accounts !== null && accounts > 0 ? tr("Manage ({0})", {0: String(accounts)}) : accounts === 0 ? tr("Add API key") : tr("Manage")}
    </Link></footer>
  </article>;
}

export function NodeForm({ node, onDone, onCancel, onDirtyChange, onSubmittingChange }: { node?: Node; onDone: (node?: Node, addKey?: boolean) => void; onCancel: () => void; onDirtyChange?: (dirty: boolean) => void; onSubmittingChange?: (submitting: boolean) => void }) {
  const tr = useTranslator();
  const editing = Boolean(node);
  const [form, setForm] = useState(
    node
      ? {
          type: node.type as "openai-compatible" | "anthropic-compatible",
          name: node.name,
          prefix: node.prefix ?? "",
          apiType: node.apiType ?? "chat",
          baseUrl: node.baseUrl ?? "",
          chatPath: node.chatPath ?? "",
          modelsPath: node.modelsPath ?? "",
        }
      : { ...blankNode },
  );
  useEffect(() => { onDirtyChange?.(JSON.stringify(form) !== JSON.stringify(blankNode)); }, [form, onDirtyChange]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [uncertain, setUncertain] = useState(false);
  const submitting = useRef(false);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setForm((f) => ({ ...f, [k]: e.target.value }));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (submitting.current || uncertain) return;
    submitting.current = true;
    onSubmittingChange?.(true);
    setBusy(true);
    setError("");
    const addKey = (e.nativeEvent as SubmitEvent).submitter?.getAttribute("value") !== "later";
    const payload: Record<string, JsonValue> = {
      name: form.name.trim(),
      baseUrl: form.baseUrl.trim(),
      chatPath: form.chatPath.trim() || null,
      modelsPath: form.modelsPath.trim() || null,
    };
    if (!editing) {
      payload.type = form.type;
      payload.prefix = form.prefix.trim();
    }
    if (form.type === "openai-compatible") payload.apiType = form.apiType;
    try {
      if (editing && node) {
        await api.patch(`/api/provider-nodes/${node.id}`, payload);
        if (alive.current) onDone(node, false);
      } else {
        const result = await api.post<{ node?: Node }>("/api/provider-nodes", payload);
        if (typeof result.node?.id !== "string" || !result.node.id.trim() || result.node.id !== result.node.id.trim()) throw new Error("Missing provider identity");
        if (alive.current) onDone(result.node, addKey);
      }
    } catch (error) {
      if (alive.current) {
        // These statuses are authoritative pre-write rejections from the API.
        // Transport failures, malformed success bodies and server errors remain
        // unknown writes: never invite a duplicate create after those failures.
        const rejected = error instanceof ApiError && [400, 403, 404, 409, 422, 429].includes(error.status);
        setError(rejected ? tr(error.message) : tr(editing ? "Endpoint could not be saved." : "Creation was not confirmed. Close and reload the provider list before creating again."));
        if (!editing && !rejected) setUncertain(true);
      }
    } finally { submitting.current = false; onSubmittingChange?.(false); if (alive.current) setBusy(false); }
  }

  return (
    <form className="stack-form" onSubmit={submit}>
      <label>{tr("Name")}<input value={form.name} onChange={set("name")} required maxLength={200} />
      </label>
      <label>{tr("Wire format")}<select value={form.type} onChange={set("type")} disabled={editing}>
          <option value="openai-compatible">{tr("OpenAI-compatible")}</option>
          <option value="anthropic-compatible">{tr("Anthropic-compatible")}</option>
        </select>
      </label>
      {!editing && (
        <label>{tr("Request prefix")}<input value={form.prefix} onChange={set("prefix")} required maxLength={100} placeholder="muse" />
        </label>
      )}
      {editing && <p className="muted">{tr("Prefix")}<code>{form.prefix || "—"}</code>{tr("— fixed after creation.")}</p>}
      {form.type === "openai-compatible" && (
        <label>{tr("API type")}<select value={form.apiType} onChange={set("apiType")}>
            {API_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
          </select>
        </label>
      )}
      <label>{tr("Base URL")}<input value={form.baseUrl} onChange={set("baseUrl")} required placeholder="https://bridge.example/v1" />
      </label>
      <label>{tr("Chat path override")}<input value={form.chatPath} onChange={set("chatPath")} placeholder="/chat/completions" />
      </label>
      <label>{tr("Models path override")}<input value={form.modelsPath} onChange={set("modelsPath")} placeholder="/models" />
      </label>
      {!editing && <p className="muted">{tr("Credentials belong to accounts, not this endpoint. Create without key saves the endpoint for later; it is not a no-auth mode.")}</p>}
      {error && <div className="bad" role="alert">{tr(error)}</div>}
      <div className="row-actions">
        <button type="submit" className="btn-add" disabled={busy || uncertain || !form.name.trim() || !form.baseUrl.trim()}>
          {busy ? "…" : editing ? tr("Save") : tr("Create & add API key")}
        </button>
        {!editing && <button type="submit" name="next" value="later" className="btn-ghost" disabled={busy || uncertain || !form.name.trim() || !form.baseUrl.trim()}>{tr("Create without key")}</button>}
        <button type="button" className="btn-ghost" disabled={busy} onClick={onCancel}>{tr("Cancel")}</button>
      </div>
    </form>
  );
}

export function ProviderDetail() {
  const tr = useTranslator();
  const confirmation = useConfirmation();
  const bulkLock = useRef(false);
  const { providerId = "" } = useParams<{ providerId: string }>();
  const [searchParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const handoff = location.state as { createdNode?: Node; addKeyFor?: string } | null;

  const state = useFetch<ProvidersResponse>("/api/providers");
  const accountsState = useFetch<{ connections?: Account[] }>("/api/connections");
  const nodesState = useFetch<{ nodes?: Node[] }>("/api/provider-nodes");
  const flowsState = useFetch<{ providers?: { id: string; flowType: FlowType; legacyDevice?: boolean; redirectUri?: string }[] }>("/api/oauth/providers");
  const flows = useMemo(
    () => new Map((flowsState.status === "ok" ? flowsState.data.providers ?? [] : []).map((f) => [f.id, f])),
    [flowsState],
  );

  const providers = state.status === "ok" ? state.data.providers ?? [] : [];
  const allAccounts = accountsState.status === "ok" ? accountsState.data.connections ?? [] : [];
  const nodes = nodesState.status === "ok" ? nodesState.data.nodes ?? [] : [];
  const loading = state.status === "loading" || accountsState.status === "loading" || nodesState.status === "loading";

  const refresh = () => {
    orderState.reload();
    state.reload();
    accountsState.reload();
    nodesState.reload();
    setTagRevision(r => r + 1);
  };

  const target = useMemo(() => resolveProviderTarget(providerId, providers,
    handoff?.createdNode?.id === providerId && !nodes.some(n => n.id === providerId) ? [...nodes, handoff.createdNode] : nodes), [providerId, providers, nodes, handoff]);
  const rawAuthParam = searchParams.get("auth") ?? searchParams.get("tab") ?? "";
  const requestedBucket: AccountTab =
    rawAuthParam === "oauth" || rawAuthParam === "apikey" || rawAuthParam === "custom"
      ? rawAuthParam
      : target?.defaultTab ?? "oauth";
  const backTab: AccountTab = target?.isCustomNode
    ? "custom"
    : requestedBucket === "apikey" && target?.canApiKey
      ? "apikey"
      : requestedBucket === "oauth" && target?.canOauth
        ? "oauth"
        : target?.defaultTab ?? requestedBucket;
  const detailTab = searchParams.get("tab") === "models" ? "models" : searchParams.get("tab") === "import" ? "import" : "accounts";
  const backHref = `/providers?tab=${encodeURIComponent(backTab)}`;
  const providerAccounts = useMemo(
    () => accountsForProvider(allAccounts, providerId, backTab),
    [allAccounts, providerId, backTab],
  );
  // The rank belongs to the whole provider, never the current auth tab, search or tag filter.
  const orderRows = useMemo(() => allAccounts.filter(a => a.provider === providerId), [allAccounts, providerId]);
  const accountOrder = useMemo(() => orderRows.map(a => a.id), [orderRows]);
  const rankChanges = useMemo(() => changedPriorities(orderRows), [orderRows]);
  const healthPath = `/api/providers/${encodeURIComponent(providerId)}/order-health`;
  const orderState = useFetch<OrderHealth>(detailTab === "accounts" && rankChanges.length ? healthPath : null);
  const positions = useMemo(() => new Map(accountOrder.map((id, i) => [id, i + 1])), [accountOrder]);
  const [ranking, setRanking] = useState<Account | null>(null);
  const routing = state.data?.accountRouting;
  // A normal move also renumbers its peers. Require a reviewed repair first
  // rather than displaying synthetic positions as the damaged stored ranks.
  const canReorder = !!routing && accountOrder.length > 1 && rankChanges.length === 0;
  useEffect(() => { setRanking(null); }, [providerId, backTab]);
  const [availabilityId, setAvailabilityId] = useState<string | null>(null);
  useEffect(() => { setAvailabilityId(null); }, [providerId, backTab, detailTab]);
  const availabilityAccount = providerAccounts.find(a => a.id === availabilityId);
  const activeCount = useMemo(
    () => providerAccounts.filter((a) => a.isActive && a.testStatus === "active").length,
    [providerAccounts],
  );
  const flow = flows.get(providerId);

  const [connecting, setConnecting] = useState(false);
  const [addingKey, setAddingKey] = useState(handoff?.addKeyFor === providerId && handoff?.createdNode?.id === providerId);
  const keySubmitting = useRef(false);
  const [keyUncertain, setKeyUncertain] = useState(false);
  const currentProviderId = useRef(providerId);
  currentProviderId.current = providerId;
  const addKeyTrigger = useRef<HTMLButtonElement>(null);
  const keyWasOpen = useRef(addingKey);
  useEffect(() => {
    if (keyWasOpen.current && !addingKey) {
      const frame = requestAnimationFrame(() => addKeyTrigger.current?.focus());
      keyWasOpen.current = addingKey;
      return () => cancelAnimationFrame(frame);
    }
    keyWasOpen.current = addingKey;
    return undefined;
  }, [addingKey]);
  const [bulkOpen, setBulkOpen] = useState(false);
  const [editingNode, setEditingNode] = useState(false);
  const [label, setLabel] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [augmentApiUrl,setAugmentApiUrl]=useState("");
  useEffect(() => { setApiKey(""); setLabel(""); setAddingKey(handoff?.addKeyFor === providerId && handoff?.createdNode?.id === providerId); }, [providerId]);

  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [accountSearch, setAccountSearch] = useState("");
  const [tagInput, setTagInput] = useState("");
  const [tagFilter, setTagFilter] = useState("");
  const [tagRevision, setTagRevision] = useState(0);
  const [tagResult, setTagResult] = useState<{ tag: string; revision: number; ids: Set<string> | null; error: boolean } | null>(null);
  useEffect(() => {
    if (!tagFilter) return;
    const controller = new AbortController();
    api.get<{ connections?: Account[] }>(`/api/connections?tag=${encodeURIComponent(tagFilter)}`, controller.signal)
      .then(data => { if (!controller.signal.aborted) setTagResult({ tag: tagFilter, revision: tagRevision, ids: new Set((data.connections ?? []).map(a => a.id)), error: false }); })
      .catch(() => { if (!controller.signal.aborted) setTagResult({ tag: tagFilter, revision: tagRevision, ids: null, error: true }); });
    return () => controller.abort();
  }, [tagFilter, tagRevision]);
  const tagReady = !tagFilter || (tagResult?.tag === tagFilter && tagResult.revision === tagRevision);
  const visibleAccounts = useMemo(() => filterProviderAccounts(providerAccounts, accountSearch).filter(a => !tagFilter || (tagReady && tagResult?.ids?.has(a.id))), [providerAccounts, accountSearch, tagFilter, tagReady, tagResult]);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkResults, setBulkResults] = useState<BulkResult[]>([]);
  const [batchDialog, setBatchDialog] = useState<"rename" | "add" | "remove" | "cooldown" | "delete" | "disable" | null>(null);
  const [batchValue, setBatchValue] = useState("");
  const [batchError, setBatchError] = useState("");
  const batchTrigger = useRef<HTMLButtonElement | null>(null);
  const restoreBatchFocus = useRef(false);
  const { language } = usePreferences();
  const [results, setResults] = useState<Record<string, string>>({});
  const [rotatingId, setRotatingId] = useState<string | null>(null);
  const [newKey, setNewKey] = useState("");
  const [editingRulesAccount, setEditingRulesAccount] = useState<Account | null>(null);
  const [excludedModelsText, setExcludedModelsText] = useState("");

  const { busy, error: actionError, run, confirmationDialog } = useAction(refresh);
  const inventoryReady = [state, accountsState, nodesState].every(reader => reader.status === "ok" && !reader.stale && !reader.pending);
  const locked = busy !== null || bulkBusy || !inventoryReady;
  const health = orderState.data;
  const matchingSnapshot = health?.provider === providerId && health.total === accountOrder.length &&
    health.preview?.length === rankChanges.length && health.preview.every((entry, index) => {
      const rank = rankChanges[index];
      return entry.id === rank.id && entry.to === rank.to && (entry.from === "invalid" ? null : entry.from) === rank.from;
    });
  async function repairOrder() {
    if (!health || !matchingSnapshot || health.healthy || locked || orderState.pending || orderState.stale) return;
    const result = await run("repair-priorities", async () => {
      if (currentProviderId.current !== health.provider) return;
      try {
        return await api.post<{ changed: boolean }>(`${healthPath}/repair`, { order: health.order, revision: health.revision });
      } catch (error) {
        refresh();
        throw new Error(tr(error instanceof ApiError && error.status === 409
          ? "Account order changed. Review the refreshed priorities."
          : "Repair was not confirmed. Check priorities before retrying."));
      }
    }, {
      title: tr("Repair priorities?"), resource: target?.label ?? providerId, action: tr("Repair priorities"),
      description: tr("Renumber all {0} accounts in the current provider order, including disabled accounts and all sign-in methods. Only priorities change.", { 0: health.total }),
    });
    if (result && currentProviderId.current === providerId) toast.success(tr("Priorities are in order"));
  }
  async function moveAccount(account: Account, priority: number) {
    if (locked || !canReorder || !positions.has(account.id) || priority < 1 || priority > accountOrder.length || priority === positions.get(account.id)) return;
    const result = await run(`rank-${account.id}`, async () => {
      try {
        return await api.patch<{success: boolean}>(`/api/connections/${encodeURIComponent(account.id)}`, { priority, expectedOrder: accountOrder });
      } catch (error) {
        if (error instanceof ApiError && [404, 409].includes(error.status)) {
          setRanking(null);
          refresh();
        }
        throw error;
      }
    });
    if (result?.success) {
      setRanking(null);
      toast.success(tr("Moved {0} to priority #{1}", { 0: account.name ?? account.id.slice(0, 8), 1: priority }));
    }
  }
  const batchFocusFallback = () => {
    restoreBatchFocus.current = true;
    return document.getElementById("provider-connected-accounts-heading");
  };
  useEffect(() => {
    if (locked || !restoreBatchFocus.current) return;
    const frame = requestAnimationFrame(() => {
      restoreBatchFocus.current = false;
      if (document.activeElement?.id === "provider-connected-accounts-heading" && !batchTrigger.current?.disabled) {
        batchTrigger.current?.focus();
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [locked]);
  const rotatingAccount = useMemo(
    () => (rotatingId ? providerAccounts.find((a) => a.id === rotatingId) ?? null : null),
    [rotatingId, providerAccounts],
  );

  async function addSingleKey(e: React.FormEvent) {
    e.preventDefault();
    if (keySubmitting.current || locked || keyUncertain) return;
    keySubmitting.current = true;
    const made = await run("add-key", () =>
      api.post("/api/connections", {
        provider: providerId,
        ...(providerId === 'augment-api' ? {apiUrl:augmentApiUrl} : {}),
        name: label.trim() || `${target?.label ?? providerId}-${providerAccounts.length + 1}`,
        apiKey: apiKey.trim(),
      }).catch((error) => {
        const rejected = error instanceof ApiError && [400, 403, 404, 409, 422, 429].includes(error.status);
        if (!rejected && currentProviderId.current === providerId) setKeyUncertain(true);
        throw new Error(tr(rejected ? "API key could not be saved. The endpoint is retained; retry saving the key only." : "Key save was not confirmed. Reload and inspect accounts before adding another key."));
      }),
    );
    keySubmitting.current = false;
    if (currentProviderId.current !== providerId) return;
    if (made) {
      setApiKey("");
      setLabel("");
      setAddingKey(false);
      toast.success(tr("Added API key to {0}", { 0: target?.label ?? providerId }));
    }
  }

  async function deleteNode() {
    if (!target?.node || locked) return;
    const id = target.node.id;
    const out = await run(
      "del-node",
      () => api.delete(`/api/provider-nodes/${encodeURIComponent(id)}`),
      {
        title: tr("Delete custom provider?"),
        description: tr("This deletes the endpoint and all its connected accounts, including stored credentials. It also removes this provider’s local model configuration."),
        resource: `${target.label} / ${id}`,
        action: tr("Delete"),
        danger: true,
      },
    );
    if (out) {
      toast.success(tr("Deleted custom provider \"{0}\"", { 0: target.label }));
      navigate("/providers?tab=custom");
    }
  }

  async function bulk(action: BulkAction) {
    const ids = selectedAccounts(visibleAccounts, selected);
    if (locked || bulkLock.current || ids.length === 0) return;
    bulkLock.current = true;
    const accepted = await confirmation.confirm({
      title: tr(action === "enable" ? "Enable selected accounts?" : action === "disable" ? "Disable selected accounts?" : action === "delete" ? "Delete selected accounts?" : "Test selected accounts?"),
      description: tr(action === "delete" ? "Stored credentials will be removed. Only the listed accounts will change." : "Only the listed accounts will be affected."),
      resource: ids.join("\n"),
      action: tr(action === "enable" ? "Enable" : action === "disable" ? "Disable" : action === "delete" ? "Delete" : "Test"),
      danger: action !== "test",
    });
    if (!accepted || currentProviderId.current !== providerId) {
      bulkLock.current = false;
      return;
    }
    setBulkBusy(true);
    setBulkResults([]);
    if (action === "delete") requestAnimationFrame(() => document.getElementById("provider-connected-accounts-heading")?.focus());
    try {
      const out = await runBulk(ids, action, (method, path, body) =>
        method === "PATCH" ? api.patch(path, body!) : method === "DELETE" ? api.delete(path) : api.post(path),
      );
      setBulkResults(out);
      setResults(Object.fromEntries(out.map((r) => [r.id, r.message])));
      const okCount = out.filter((r) => r.ok).length;
      const failCount = out.length - okCount;
      if (failCount === 0) toast.success(tr("Bulk {0}: {1}/{2} succeeded", { 0: tr(action), 1: okCount, 2: out.length }));
      else toast.warning(tr("Bulk {0}: {1} succeeded, {2} failed", { 0: tr(action), 1: okCount, 2: failCount }));
      if (action === "delete") {
        setSelected((s) => new Set([...s].filter((id) => !out.some((r) => r.id === id && r.ok))));
      }
    } finally {
      bulkLock.current = false;
      setBulkBusy(false);
      refresh();
    }
  }

  async function submitBatch() {
    const ids = selectedAccounts(visibleAccounts, selected);
    if (!batchDialog || locked || bulkLock.current || !ids.length) return;
    if ((batchDialog === "rename" || batchDialog === "add" || batchDialog === "remove") && !batchValue.trim()) { setBatchError(tr("Enter a value.")); return; }
    if (batchDialog === "delete" || batchDialog === "disable") { const action = batchDialog; setBatchDialog(null); await bulk(action); return; }
    if (ids.length > 100) { setBatchError(tr("Select at most 100 accounts.")); return; }
    const action = batchDialog;
    const value = batchValue.trim();
    bulkLock.current = true;
    setBulkBusy(true); setBulkResults([]); setBatchError("");
    try {
      const path = action === "rename" ? "bulk-rename" : action === "cooldown" ? "bulk-release-cooldown" : "bulk-tags";
      const body: JsonValue = action === "rename" ? { ids, pattern: value } : action === "cooldown" ? { ids } : { ids, operation: action, tags: [value] };
      const out = await api.post<{ results: { id: string; success: boolean; error?: string }[] }>(`/api/connections/${path}`, body);
      const byId = new Map(out.results.map(r => [r.id, r]));
      const results = ids.map(id => { const r = byId.get(id); return { id, ok: r?.success === true, message: r?.success ? "Success" : r?.error ?? "No result returned" }; });
      setBulkResults(results); setResults(Object.fromEntries(results.map(r => [r.id, r.message]))); setBatchDialog(null);
    } catch (e) { setBatchError(tr(e instanceof Error ? e.message : "Request failed")); }
    finally { bulkLock.current = false; setBulkBusy(false); refresh(); }
  }

  async function test(id: string) {
    const out = await run(`test-${id}`, () => api.post<{ ok: boolean; error: string | null }>(`/api/connections/${id}/test`));
    if (out) {
      setResults((r) => ({ ...r, [id]: out.ok ? "key works ✓" : `failed: ${out.error ?? "rejected"}` }));
      if (out.ok) toast.success(tr("Account test passed"));
      else toast.error(errorTitle(out.error ?? undefined, undefined, language) || tr("Account test failed"));
    }
  }

  async function refreshToken(id: string) {
    const out = await run(`refresh-tok-${id}`, () =>
      api.post<{ ok: boolean; tokenExpiresAt?: string | null; error?: string }>(`/api/connections/${id}/refresh-token`),
    );
    if (out && out.ok) {
      setResults((r) => ({ ...r, [id]: "token refreshed ✓" }));
      toast.success(tr("OAuth token refreshed and rotated"));
    }
  }

  async function rotate(e: React.FormEvent, id: string) {
    e.preventDefault();
    const out = await run(`rot-${id}`, () => api.post(`/api/connections/${id}/rotate-key`, { apiKey: newKey.trim() }));
    if (out) {
      setRotatingId(null);
      setNewKey("");
      setResults((r) => ({ ...r, [id]: "key rotated ✓" }));
      toast.success(tr("API key rotated"));
    }
  }

  if (loading && !target) {
    return (
      <div className="page">
        <p><Link to={backHref}>{tr("← All Providers")}</Link></p>
        <LoadingState label={tr("Loading provider")} />
      </div>
    );
  }

  if (!target) {
    return (
      <div className="page">
        <p><Link to={backHref}>{tr("← All Providers")}</Link></p>
        <h1>{tr("Provider not found")}</h1>
        <p className="muted">{tr("No provider or custom endpoint matches")}<code>{providerId}</code>.</p>
      </div>
    );
  }

  const ids = selectedAccounts(visibleAccounts, selected);
  const status = activeCount > 0 ? "ok" : providerAccounts.length === 0 ? "disabled" : "down";

  return (
    <div className="page">
      {confirmation.dialog}{confirmationDialog}
      <ReadFreshness state={accountsState} />
      <p style={{ marginBottom: 12 }}>
        <Link to={backHref} className="back-link">
          <ArrowLeft size={14} />
          <span>{tr("All Providers")}</span>
        </Link>
      </p>

      <div className="section-head" style={{ alignItems: "flex-start", marginBottom: 20 }}>
        <div>
          <h1 style={{ marginBottom: 6, display: "flex", alignItems: "center", gap: 10 }}>
            {target.label}
            <code className="provider-id">{target.code}</code>
            <span className="vendor-badge">{target.badge}</span>
          </h1>
          <div className="provider-meta" style={{ fontSize: 14 }}>
            <span className={`health ${status}`}>{status === "disabled" ? tr("no accounts") : tr(status)}</span>
            <span>
              {providerAccounts.length > 0
                ? tr("{0}/{1} active accounts", {0: String(activeCount),1: String(providerAccounts.length)})
                : tr("0 accounts connected")}
            </span>
            {target.isCustomNode && target.node?.baseUrl && (
              <span className="muted">· {target.node.baseUrl}</span>
            )}
          </div>
        </div>

        <div className="row-actions">
          {backTab === "oauth" && target.canOauth && flow?.flowType && (
            <button type="button" className="btn-add" onClick={() => setConnecting(true)}>
              <Link2 size={14} />
              <span>{tr("Connect OAuth")}</span>
            </button>
          )}
          {(backTab === "apikey" || backTab === "custom") && target.canApiKey && (
            <>
              <button type="button" className="btn-add" ref={addKeyTrigger} onClick={() => setAddingKey(true)}>
                <KeyRound size={14} />
                <span>{tr("Add API key")}</span>
              </button>
              <button type="button" className="btn-ghost" onClick={() => setBulkOpen(true)}>
                <Layers size={14} />
                <span>{tr("Bulk import")}</span>
              </button>
            </>
          )}
          {target.isCustomNode && (
            <>
              <button type="button" className="btn-ghost" onClick={() => setEditingNode(true)}>
                <Settings2 size={14} />
                <span>{tr("Edit endpoint")}</span>
              </button>
              <button type="button" className="btn-danger" disabled={locked} onClick={deleteNode}>
                <Trash2 size={14} />
                <span>{tr("Delete provider")}</span>
              </button>
            </>
          )}
          <ReloadButton label={tr("Reload")} disabled={busy !== null || bulkBusy || state.pending || accountsState.pending} onClick={refresh} />
        </div>
      </div>

      {target.isCustomNode && accountsState.status === "ok" && providerAccounts.length === 0 && <p className="muted" role="status">{tr("No accounts connected")} — {tr("Add an API key to connect an account. The endpoint is saved.")}</p>}

      {flow?.flowType && (
        <Modal
          open={connecting}
          onOpenChange={setConnecting}
          title={tr("Connect {0} via OAuth", {0: String(target.label)})}
          description={tr("Authorize an account with the upstream provider and store its encrypted OAuth credentials.")}
        >
          <OAuthConnect
            provider={providerId}
            flow={flow.flowType}
            legacyDevice={flow.legacyDevice}
            redirectUri={flow.redirectUri}
            onDone={() => {
              setConnecting(false);
              toast.success(tr("Connected {0} OAuth account", { 0: target.label }));
              refresh();
            }}
            onClose={() => setConnecting(false)}
          />
        </Modal>
      )}

      <Modal
        open={addingKey}
        returnFocusFallback={() => addKeyTrigger.current}
        onOpenChange={(open) => {
          if (!open && (keySubmitting.current || ((apiKey || label) && !window.confirm(tr("Discard this API key draft?"))))) return;
          setAddingKey(open);
          if (!open) { setApiKey(""); setLabel(""); }
        }}
        title={tr("Add API key — {0}", {0: String(target.label)})}
        description={tr("Add a credential account for this endpoint. Encryption at rest depends on the server storage-encryption configuration.")}
      >
        <form className="stack-form custom-credential-form" onSubmit={addSingleKey}>
          <label>{tr("Account label (optional)")}<input
              type="text"
              placeholder={tr("{0} account", { 0: target.label })}
              value={label}
              maxLength={200}
              onChange={(e) => setLabel(e.target.value)}
            />
          </label>
          {providerId === 'augment-api' && <label>{tr("Tenant API URL")}<input type="url" required value={augmentApiUrl} onChange={e=>setAugmentApiUrl(e.target.value)} placeholder="https://your-tenant.api.augmentcode.com"/><span className="muted">{tr("Native API; token budgets and sampling options are unsupported and rejected. Use canonical tenant model IDs; not CLI aliases.")}</span></label>}
          <label>{tr("API key / token")}<input
              type="password"
              placeholder={tr("API key (min 8 chars)")}
              autoComplete="off"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              required
              minLength={8}
            />
          </label>
          {actionError && <div className="bad">{actionError}</div>}
          <div className="row-actions">
            <button type="submit" className="btn-add" disabled={locked || keyUncertain || apiKey.trim().length < 8}>
              {busy === "add-key" ? "…" : tr("Save key")}
            </button>
            <button
              type="button"
              className="btn-ghost"
              onClick={() => {
                if (keySubmitting.current || ((apiKey || label) && !window.confirm(tr("Discard this API key draft?")))) return;
                setAddingKey(false);
                setApiKey("");
                setLabel("");
              }}
            >{tr("Cancel")}</button>
          </div>
        </form>
      </Modal>

      <Modal
        open={bulkOpen}
        onOpenChange={setBulkOpen}
        title={tr("Bulk import API keys — {0}", {0: String(target.label)})}
        description={tr("Paste one API key per line. Append |label to assign a custom account name.")}
        maxWidth="580px"
      >
        <BulkAddForProvider
          providerId={providerId}
          onDone={() => {
            refresh();
          }}
          onClose={() => setBulkOpen(false)}
        />
      </Modal>

      {target.node && (
        <Modal
          open={editingNode}
          onOpenChange={setEditingNode}
          title={tr("Edit {0} endpoint", {0: String(target.label)})}
          description={tr("Update the upstream base URL, API type, or path overrides.")}
        >
          <NodeForm
            node={target.node}
            onCancel={() => setEditingNode(false)}
            onDone={() => {
              setEditingNode(false);
              toast.success(tr("Updated {0}", { 0: target.label }));
              refresh();
            }}
          />
        </Modal>
      )}

      <Modal
        open={rotatingAccount !== null}
        onOpenChange={(open) => {
          if (!open) {
            setRotatingId(null);
            setNewKey("");
          }
        }}
        title={tr("Rotate API key — {0}", {0: String(rotatingAccount?.name ?? rotatingAccount?.id.slice(0, 8) ?? "")})}
        description={tr("Replaces the stored key in place while keeping the account's priority, ID, and usage history.")}
      >
        {rotatingAccount && (
          <form className="stack-form" onSubmit={(e) => rotate(e, rotatingAccount.id)}>
            <label>{tr("New API key")}<input
                type="password"
                placeholder={tr("New API key (min 8 chars)")}
                value={newKey}
                minLength={8}
                required
                autoComplete="off"
                autoFocus
                onChange={(e) => setNewKey(e.target.value)}
              />
            </label>
            {actionError && <div className="bad">{actionError}</div>}
            <div className="row-actions">
              <button type="submit" className="btn-add" disabled={locked || newKey.trim().length < 8}>
                {busy === `rot-${rotatingAccount.id}` ? "…" : tr("Rotate key")}
              </button>
              <button
                type="button"
                className="btn-ghost"
                onClick={() => {
                  setRotatingId(null);
                  setNewKey("");
                }}
              >{tr("Cancel")}</button>
            </div>
          </form>
        )}
      </Modal>

      <Modal
        open={editingRulesAccount !== null}
        onOpenChange={(open) => {
          if (!open) {
            setEditingRulesAccount(null);
            setExcludedModelsText("");
          }
        }}
        title={tr("Account model rules — {0}", {
          0: String(editingRulesAccount?.name ?? editingRulesAccount?.id.slice(0, 8) ?? ""),
        })}
        description={tr("Exclude specific models or wildcard patterns (e.g. claude-opus-*) from routing to this account.")}
      >
        {editingRulesAccount && (
          <form
            className="stack-form provider-model-rules"
            onSubmit={async (e) => {
              e.preventDefault();
              const list = excludedModelsText
                .split(/[\n,]/)
                .map((s) => s.trim())
                .filter(Boolean);
              const out = await run(`rules-${editingRulesAccount.id}`, () =>
                api.patch(`/api/connections/${editingRulesAccount.id}`, { excludedModels: list }),
              );
              if (out) {
                toast.success(tr("Account model rules updated"));
                setEditingRulesAccount(null);
                setExcludedModelsText("");
              }
            }}
          >
            <label>
              {tr("Excluded model patterns (one per line or comma-separated)")}
              <textarea
                rows={4}
                placeholder={"claude-opus-*\ngemini-4-argon-high"}
                value={excludedModelsText}
                onChange={(e) => setExcludedModelsText(e.target.value)}
              />
            </label>
            {actionError && <div className="bad">{actionError}</div>}
            <div className="row-actions">
              <button type="submit" className="btn-add" disabled={locked}>
                {busy === `rules-${editingRulesAccount.id}` ? "…" : tr("Save model rules")}
              </button>
              <button
                type="button"
                className="btn-ghost"
                onClick={() => {
                  setEditingRulesAccount(null);
                  setExcludedModelsText("");
                }}
              >
                {tr("Cancel")}
              </button>
            </div>
          </form>
        )}
      </Modal>

      <nav className="provider-workspace-tabs" aria-label={tr("Provider workspace")}>
        {(
          !target.isCustomNode
            ? ([ ["accounts", "Accounts"], ["models", "Models"], ["import", "Import"] ] as const)
            : ([ ["accounts", "Accounts"], ["models", "Models"] ] as const)
        ).map(([id, title]) => (
          <Link
            key={id}
            aria-current={detailTab === id ? "page" : undefined}
            className={detailTab === id ? "active" : ""}
            to={id === "accounts" ? `?tab=${encodeURIComponent(backTab)}` : `?tab=${id}&auth=${encodeURIComponent(backTab)}`}
          >
            {tr(title)}
          </Link>
        ))}
      </nav>
      {detailTab === "models" && <ProviderModels key={`${providerId}:${backTab}`} providerId={providerId} accounts={inventoryReady ? providerAccounts : undefined} />}
      {detailTab === "import" && <ProviderImport key={providerId} providerId={providerId} onSaved={refresh} />}
      {detailTab === "accounts" && <section className="accounts card" style={{ marginTop: 16 }}>
        {routing && <ProviderStrategy key={`${providerId}:${routing.revision}`} routing={routing} provider={providerId} disabled={locked} reload={state.reload} />}
        {orderState.error || (health && !matchingSnapshot && !orderState.pending && inventoryReady)
          ? <div className="account-order-status"><span role="status">{tr("Priority check unavailable")}</span>
            <ReloadButton label={tr("Retry")} disabled={orderState.pending || busy !== null || bulkBusy} onClick={refresh} /></div>
          : health && matchingSnapshot && <OrderStatus health={health} names={new Map(orderRows.map(a => [a.id, a.name ?? ""]))}
            disabled={locked || orderState.pending || orderState.stale} repair={repairOrder} />}
        {ranking && positions.has(ranking.id) && <PriorityDialog key={ranking.id} account={ranking.name ?? ranking.id.slice(0, 8)}
          position={positions.get(ranking.id)!} count={accountOrder.length} disabled={locked}
          move={position => void moveAccount(ranking, position)} close={() => setRanking(null)} />}
        {availabilityAccount && <AccountAvailability key={availabilityAccount.id} account={availabilityAccount} disabled={locked}
          onUpdated={accountsState.reload} close={() => setAvailabilityId(null)} />}
        <div className="section-head" style={{ marginBottom: 12 }}>
          <h2 id="provider-connected-accounts-heading" tabIndex={-1} style={{ margin: 0 }}>{tr("Connected accounts")}<span className="tab-count">{providerAccounts.length}</span>
          </h2>
          {visibleAccounts.length > 0 && (
            <div className="toolbar" style={{ margin: 0 }}>
              <label className="check">
                <input
                  type="checkbox"
                  disabled={locked}
                  checked={ids.length === visibleAccounts.length && visibleAccounts.length > 0}
                  ref={(el) => {
                    if (el) el.indeterminate = ids.length > 0 && ids.length < visibleAccounts.length;
                  }}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    setSelected(previous => updateVisibleAccountSelection(previous, visibleAccounts, checked));
                  }}
                />{tr("Select all visible (")}{ids.length}/{visibleAccounts.length})
              </label>
              {(
                [
                  ["enable", "Enable"],
                  ["disable", "Disable"],
                  ["cooldown", "Clear cooldown"],
                  ["test", "Test selected"],
                  ["delete", "Delete selected"],
                ] as const
              ).map(([action, text]) => (
                <button
                  key={action}
                  type="button"
                  className={action === "delete" ? "btn-danger" : "btn-ghost"}
                  disabled={locked || ids.length === 0}
                  onClick={(event) => { if (action === "cooldown") { batchTrigger.current = event.currentTarget; setBatchValue(""); setBatchError(""); setBatchDialog(action); } else void bulk(action); }}
                >
                  {tr(text)}
                </button>
              ))}
              {([ ["rename", "Rename selected"], ["add", "Add tag"], ["remove", "Remove tag"] ] as const).map(([action, text]) => (
                <button key={action} type="button" className="btn-ghost" disabled={locked || ids.length === 0} onClick={(event) => { batchTrigger.current = event.currentTarget; setBatchValue(""); setBatchError(""); setBatchDialog(action); }}>{tr(text)}</button>
              ))}
            </div>
          )}
        </div>

        <Modal returnFocusFallback={batchFocusFallback} open={batchDialog !== null} onOpenChange={(open) => { if (!open && !bulkBusy) setBatchDialog(null); }} title={tr(batchDialog === "rename" ? "Rename selected" : batchDialog === "add" ? "Add tag" : batchDialog === "remove" ? "Remove tag" : batchDialog === "delete" ? "Delete selected" : batchDialog === "disable" ? "Disable selected" : "Clear cooldown")} description={tr(ids.length === 1 ? "{0} selected account from {1}." : "{0} selected accounts from {1}.", {0: ids.length, 1: String(target.label)}) + (batchDialog === "delete" ? ` ${tr("Stored credentials will be removed.")}` : "")}>
          {(batchDialog === "rename" || batchDialog === "add" || batchDialog === "remove") && <label>{tr(batchDialog === "rename" ? "Rename pattern" : "Tag")}<input value={batchValue} maxLength={batchDialog === "rename" ? 200 : 64} onChange={e => setBatchValue(e.target.value)} /></label>}
          {batchDialog === "rename" && <p className="muted">{tr("Use {name} and {index} in the pattern.")}</p>}
          {batchError && <p role="alert" className="bad">{tr(batchError)}</p>}
          <div className="row-actions"><button type="button" className="btn-ghost" disabled={bulkBusy} onClick={() => setBatchDialog(null)}>{tr("Cancel")}</button><button type="button" className={batchDialog === "delete" ? "btn-danger" : "btn-add"} disabled={bulkBusy} onClick={() => void submitBatch()}>{tr("Confirm")}</button></div>
        </Modal>

        <div className="panel-provider-search provider-account-search">
          <label>{tr("Search accounts")}<input type="search" aria-label={tr("Search accounts")} placeholder={tr("Account name")}
            value={accountSearch} disabled={locked} onChange={(event) => { setAccountSearch(event.target.value); setSelected(new Set()); }} />
          </label>
          {accountSearch && <button type="button" className="btn-ghost" disabled={locked} onClick={() => { setAccountSearch(""); setSelected(new Set()); }}>{tr("Clear search")}</button>}
          <form onSubmit={event => { event.preventDefault(); const value = tagInput.trim(); if (value) setTagFilter(value); }} className="panel-provider-search">
            <label>{tr("Filter by tag")}<input type="search" aria-label={tr("Filter by tag")} maxLength={64} value={tagInput} disabled={locked} onChange={event => setTagInput(event.target.value)} /></label>
            <button type="submit" className="btn-ghost" disabled={locked || !tagInput.trim()}>{tr("Apply tag filter")}</button>
            {tagFilter && <button type="button" className="btn-ghost" disabled={locked} onClick={() => { setTagFilter(""); setTagInput(""); }}>{tr("Clear tag filter")}</button>}
          </form>
          <small className="muted provider-result-count" role="status">{visibleAccounts.length} / {providerAccounts.length} {tr("accounts")}</small>
        </div>
        {tagFilter && !tagReady && <p role="status">{tr("Loading tag filter…")}</p>}
        {tagFilter && tagReady && tagResult?.error && <p role="alert">{tr("Could not load tag filter.")} <button type="button" className="btn-ghost" onClick={() => setTagRevision(r => r + 1)}>{tr("Retry")}</button></p>}
        {providerAccounts.length > 0 && <p className="muted provider-account-search-hint">{tr("Changing the search clears the selection. Bulk actions apply only to selected visible accounts.")}</p>}

        {bulkBusy && <p role="status">{tr("Processing {0} selected account(s) sequentially…", {0: ids.length})}</p>}
        {bulkResults.length > 0 && (
          <div role="status" style={{ marginBottom: 12 }}>
            <p>
              {tr("Bulk result:")} <span className="ok">{tr("{0} succeeded", {0: bulkResults.filter((r) => r.ok).length})}</span>,{" "}
              <span className={bulkResults.some((r) => !r.ok) ? "bad" : "muted"}>
                {tr("{0} failed", {0: bulkResults.filter((r) => !r.ok).length})}
              </span>
              .
            </p>
          </div>
        )}
        {actionError && !addingKey && <p className="bad">{actionError}</p>}

        {providerAccounts.length === 0 ? (
          <EmptyState title={tr("No connected accounts")} description={tr("Connect an OAuth login or add an API key to {0} using the actions above.", {0: String(target.label)})} />
        ) : tagFilter && (!tagReady || tagResult?.error) ? null : visibleAccounts.length === 0 ? (
          <EmptyState title={tr("No matching accounts")} description={tr("Try another account name or tag.")} />
        ) : (
          <>
          <TableScroll label="Connected accounts" stickySelection>
          <table className="table">
            <thead>
              <tr>
                <th style={{ width: 36 }} />
                <th>{tr("Account")}</th>
                {canReorder && <th>{tr("Priority")}</th>}
                <th>{tr("Auth")}</th>
                <th>{tr("Status")}</th>
                <th>{tr("Last result / error")}</th>
                <th>{tr("Actions")}</th>
              </tr>
            </thead>
            <tbody>
              {visibleAccounts.map((a) => {
                const failing = a.testStatus !== null && a.testStatus !== "active";
                const isApiKey = a.authType === "apikey" || a.authType === "api_key";
                const labelText = a.name ?? a.id.slice(0, 8);
                const position = positions.get(a.id)!;
                return (
                  <tr key={a.id} className={a.isActive ? "" : "row-off"}>
                    <td>
                      <input
                        type="checkbox"
                        aria-label={tr("Select {0}", {0: String(labelText)})}
                        disabled={locked}
                        checked={selected.has(a.id)}
                        onChange={(e) => {
                          const checked = e.target.checked;
                          setSelected((s) => {
                            const next = new Set(s);
                            if (checked) next.add(a.id);
                            else next.delete(a.id);
                            return next;
                          });
                        }}
                      />
                    </td>
                    <td>
                      <div className="table-identity">{labelText}</div>
                      {((Array.isArray(a.tags) && a.tags.length > 0) ||
                        (Array.isArray(a.excludedModels) && a.excludedModels.length > 0)) && (
                        <div style={{ display: "flex", gap: 4, flexWrap: "wrap", marginTop: 4 }}>
                          {(a.tags ?? []).map((tag) => (
                            <span key={tag} className="vendor-badge">
                              {tag}
                            </span>
                          ))}
                          {(a.excludedModels ?? []).map((pat) => (
                            <span key={`ex-${pat}`} className="vendor-badge" title={tr("Excluded model pattern")}>
                              !{pat}
                            </span>
                          ))}
                        </div>
                      )}
                    </td>
                    {canReorder && <td>
                      <div className="account-rank" role="group" aria-label={tr("Priority for {0}", { 0: labelText })}>
                        <button type="button" className="btn-ghost" disabled={locked} aria-label={tr("Set priority for {0}", { 0: labelText })}
                          onClick={() => setRanking(a)}>#{position}</button>
                        <MoveButtons index={position - 1} count={accountOrder.length} disabled={locked} onMove={delta => void moveAccount(a, position + delta)} />
                      </div>
                    </td>}
                    <td>
                      <span className="auth-type">{isApiKey ? "apikey" : a.authType ?? "oauth"}</span>
                    </td>
                    <td className={!a.isActive ? "muted" : failing ? "bad" : "ok"}>
                      {!a.isActive ? tr("disabled") : tr(a.testStatus ?? "unchecked")}
                      {a.backoffLevel > 0 ? tr(" · backoff {0}", {0: a.backoffLevel}) : ""}
                      <CredentialExpiryHint expiresAt={a.tokenExpiresAt} />
                    </td>
                    <AccountModelTest account={a} disabled={locked}>
                      {(summary, trigger) => <>
                        <td className="account-results">
                          <div className="account-result-stack">
                            {results[a.id] && <AccountResult message={results[a.id]} provider={a.provider} />}
                            {a.lastError && <AccountResult message={a.lastError} provider={a.provider} error />}
                            {summary}
                            {(failing || a.backoffLevel > 0) && (
                              <button
                                type="button"
                                className="btn-ghost"
                                disabled={locked}
                                onClick={() => run(`cool-${a.id}`, () => api.post(`/api/connections/${a.id}/release-cooldown`))}
                              >{tr("Clear error")}</button>
                            )}
                          </div>
                        </td>
                        <td>
                          <div className="row-actions account-actions">
                            <button type="button" className="btn-ghost" disabled={locked} onClick={() => test(a.id)} title={tr("Credential check, not model inference")}>{tr("Test")}</button>
                            {trigger}
                            <DropdownMenu.Root>
                              <DropdownMenu.Trigger disabled={locked}>
                                <button type="button" className="btn-ghost" disabled={locked} aria-label={tr("More actions for {account}", { account: labelText })}>⋯</button>
                              </DropdownMenu.Trigger>
                              <DropdownMenu.Content align="end" collisionPadding={8} className="account-menu">
                                {canReorder && <PriorityMenu position={position} count={accountOrder.length} disabled={locked}
                                  move={target => void moveAccount(a, target)} edit={() => setRanking(a)} />}
                                {isApiKey ? (
                                  <DropdownMenu.Item
                                    className="btn-ghost"
                                    disabled={locked}
                                    onSelect={() => {
                                      setRotatingId(a.id);
                                      setNewKey("");
                                    }}
                                  >{tr("Rotate key")}</DropdownMenu.Item>
                              ) : (
                                  <DropdownMenu.Item
                                    className="btn-ghost"
                                    disabled={locked}
                                    title={tr("Force an immediate OAuth refresh_token exchange and extend access_token expiry")}
                                    onSelect={() => refreshToken(a.id)}
                                  >
                                    {busy === `refresh-tok-${a.id}` ? "…" : tr("Refresh token")}
                                  </DropdownMenu.Item>
                              )}
                                <DropdownMenu.Item
                                  className="btn-ghost"
                                  disabled={locked}
                                  onSelect={() => {
                                    setEditingRulesAccount(a);
                                    setExcludedModelsText((a.excludedModels ?? []).join("\n"));
                                  }}
                                >
                                  {tr("Model rules")}
                                </DropdownMenu.Item>
                                <DropdownMenu.Item className="btn-ghost" disabled={locked} onSelect={() => setAvailabilityId(a.id)}>
                                  {tr("Model availability")}
                                </DropdownMenu.Item>
                                <DropdownMenu.Item
                                  className="btn-ghost"
                                  disabled={locked}
                                  onSelect={() => run(`toggle-${a.id}`, () => api.patch(`/api/connections/${a.id}`, { isActive: !a.isActive }))}
                                >
                                  {a.isActive ? tr("Disable") : tr("Enable")}
                                </DropdownMenu.Item>
                                <DropdownMenu.Item
                                  className="btn-danger"
                                  disabled={locked}
                                  onSelect={() =>
                                    run(
                                      `del-${a.id}`,
                                      () => api.delete(`/api/connections/${a.id}`),
                                      {title:tr("Delete provider account?"),description:tr("Its stored credentials are removed."),resource:`${target?.label ?? a.provider} / ${labelText} / ${a.id}`,action:tr("Delete"),danger:true},
                                    )
                                  }
                                >{tr("Delete")}</DropdownMenu.Item>
                              </DropdownMenu.Content>
                            </DropdownMenu.Root>
                          </div>
                        </td>
                      </>}
                    </AccountModelTest>
                  </tr>
                );
              })}
            </tbody>
          </table>
          </TableScroll>
          </>
        )}
      </section>}
    </div>
  );
}

function cmp(a: Provider, b: Provider): number {
  const av = a.vendor ?? "zzz";
  const bv = b.vendor ?? "zzz";
  if (av !== bv) return av.localeCompare(bv);
  return a.id.localeCompare(b.id);
}

/** Paste many keys at once into this specific provider — one per line, "key|name" for a custom label. */
function BulkAddForProvider({
  providerId,
  onDone,
  onClose,
}: {
  providerId: string;
  onDone: () => void;
  onClose: () => void;
}) {
  const tr = useTranslator();
  const [text, setText] = useState("");
  const [result, setResult] = useState<{ created: { name: string }[]; skipped: { line: string; reason: string }[] } | null>(null);
  const { busy, error, run } = useAction(() => {
    onDone();
  });

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
    if (lines.length === 0) return;
    const out = await run("bulk", () =>
      api.post<{ created: { name: string }[]; skipped: { line: string; reason: string }[] }>("/api/connections/bulk", {
        provider: providerId,
        lines,
      }),
    );
    if (out) {
      setResult(out);
      setText("");
      toast.success(tr("Imported {0} key(s)", { 0: out.created.length }));
    }
  }

  return (
    <form className="stack-form" onSubmit={submit}>
      <label>{tr("Keys — one per line,")}<code>key|name</code>{tr("for a label")}<textarea
          rows={6}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={"sk-...|farm-account-1\nsk-...|farm-account-2"}
          required
        />
      </label>
      {error && <div className="bad">{tr(error)}</div>}
      {result && (
        <div className="ok">
          {tr(result.created.length === 1 ? "Added {0} account" : "Added {0} accounts", {0: result.created.length})}
          {result.skipped.length > 0 ? tr(", skipped {0} (first: {1})", {0: result.skipped.length, 1: tr(result.skipped[0].reason)}) : ""}.
        </div>
      )}
      <div className="row-actions">
        <button type="submit" className="btn-add" disabled={busy !== null || !text.trim()}>
          {busy === "bulk" ? "…" : tr("Import keys")}
        </button>
        <button type="button" className="btn-ghost" onClick={onClose}>{tr("Close")}</button>
      </div>
    </form>
  );
}

const actionMessages = new Set(["key works ✓", "token refreshed ✓", "key rotated ✓", "Success", "Succeeded", "Test rejected", "Request failed; retry this account", "No result returned"]);

function AccountResult({ message, provider, error }: { message: string; provider: string; error?: boolean }) {
  const { t, language } = usePreferences();
  if (!error && actionMessages.has(message)) return <span>{t(message)}</span>;
  const detail = message.replace(/^failed: /, "");
  // Short title first, then the (secret-masked) reason: the title alone drops what the operator needs to act on.
  const title = errorTitle(detail, provider, language) || t("Account test failed");
  const reason = diagnosticText(detail, language)?.replace(/\s+/g, " ").slice(0, 160);
  return <span className="bad account-result" title={diagnosticText(detail, language)}>{title}{reason && reason !== title && <small className="muted">{reason}</small>}</span>;
}
