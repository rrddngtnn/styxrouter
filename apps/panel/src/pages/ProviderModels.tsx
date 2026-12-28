import {useConfirmation} from "../components/ConfirmationDialog";
import { PanelSelect } from "../components/PanelSelect.tsx";
import { useRef, useState } from "react";
import { api } from "../lib/api.ts";
import {ReadFreshness} from "../components/OperationalUI";
import { useFetch } from "../lib/useFetch.ts";
import { useTranslator } from "../lib/useTranslator.ts";
import { Modal } from "../lib/actions.tsx";
import { ModelEditor } from "./Models.tsx";
import { ModelName } from "../components/ModelName.tsx";
import { compareModelNames, effortRange, withoutProvider } from "../lib/model-names.ts";

interface Row { manualOverlay?: Record<string, unknown> | null; id: string; name?: string; displayName?: string; modelName?: string; origin: string; apiFormat?: string; type?: string; context_length?: number | null; inputTokenLimit?: number | null; outputTokenLimit?: number | null; supportsVision?: boolean | null; baseLocalId?: string; fixedEffort?: string; capabilities?: { effort_tiers?: string[]; vision?: boolean; tool_calling?: boolean; thinking?: boolean; reasoning?: boolean } }
const rowName = (row: Row) => row.displayName ? withoutProvider(row.displayName) : row.name ?? row.modelName ?? row.id;
export function providerModelGroups(rows: Row[], search: string) {
  const groups = new Map(rows.map(row => [row.id, { row, aliases: [] as Row[] }]));
  for (const row of rows) {
    const base = row.baseLocalId && groups.get(row.baseLocalId);
    if (base && base.row !== row && row.fixedEffort && !row.manualOverlay && (row.origin === "built-in" || row.origin === "generated-effort")) {
      base.aliases.push(row);
      groups.delete(row.id);
    }
  }
  const query = search.toLowerCase();
  const matches = (row: Row) => `${row.id} ${row.displayName ?? ""} ${row.name ?? row.modelName ?? ""}`.toLowerCase().includes(query);
  return [...groups.values()].filter(({row, aliases}) => matches(row) || aliases.some(matches))
    .sort((a, b) => compareModelNames(rowName(a.row), rowName(b.row)));
}
interface DiscoveryAccount { id: string; name: string | null; isActive: boolean; modelDiscoveryEligible?: boolean }
interface NativeDiscoveryRow { connectionId: string; state?: string; count?: number; detectedAt?: string; error?: string }
type DiscoveryCapability = "supported" | "may-refresh-credentials" | "unsupported";
type Metadata = Parameters<typeof ModelEditor>[0]["model"];
export function ProviderModels({ providerId, accounts }: { providerId: string; accounts?: DiscoveryAccount[] }) {
  const tr = useTranslator();
  const confirmation = useConfirmation();
  const reviewLock = useRef(false);
  const syncLock = useRef(false);
  const path = `/api/providers/${encodeURIComponent(providerId)}/models`;
  const models = useFetch<{ prefix: string; modelDiscovery?: DiscoveryCapability; discovery?: NativeDiscoveryRow[]; models: Row[] }>(path);
  const [selectedAccountId, setSelectedAccountId] = useState("");
  const [syncingAccountId, setSyncingAccountId] = useState<string | null>(null);
  const [syncStatus, setSyncStatus] = useState<{ tone: "ok" | "bad"; text: string } | null>(null);
  const [search, setSearch] = useState("");
  const [editing, setEditing] = useState<Row | "new" | null>(null);
  const [id, setId] = useState("");
  const [name, setName] = useState("");
  const [inputLimit, setInputLimit] = useState("");
  const [outputLimit, setOutputLimit] = useState("");
  const [vision, setVision] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [metadata, setMetadata] = useState<Metadata | null>(null);
  const [probe, setProbe] = useState<Row | null>(null);

  const [probeResult, setProbeResult] = useState("");
  const [testing, setTesting] = useState(false);
  async function runProbe(e: React.FormEvent) {
    e.preventDefault();
    if (!probe || models.status !== "ok" || !models.data.prefix || testing) return;
    setTesting(true); setProbeResult("");
    try {
      const response = await fetch("/api/model-test", { method: "POST", redirect: "error", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ model: `${models.data.prefix}/${probe.id}` }) });
      const payload = await response.json().catch(() => null);
      if (!response.ok) {
        // Do not display upstream error text: providers can echo credentials or other secrets.
        const reason = response.status === 401 ? tr("Authentication required") : response.status === 403 ? tr("Access denied") : response.status === 429 ? tr("Quota exhausted or rate limited") : "";
        setProbeResult(`${tr("Test failed")} (HTTP ${response.status})${reason ? `: ${reason}` : ""}`);
      } else if (payload?.ok === true) {
        setProbeResult(tr("Test succeeded"));
      } else {
        setProbeResult(tr("Test failed: invalid completion response"));
      }
    } catch { setProbeResult(tr("Test failed")); }
    finally { setTesting(false); }
  }
  function edit(row: Row | "new") { setEditing(row); setId(row === "new" ? "" : row.id); setName(row === "new" ? "" : row.name ?? row.modelName ?? row.id); setInputLimit(row === "new" || row.inputTokenLimit == null ? "" : String(row.inputTokenLimit)); setOutputLimit(row === "new" || row.outputTokenLimit == null ? "" : String(row.outputTokenLimit)); setVision(row === "new" || row.supportsVision == null ? "" : String(row.supportsVision)); setError(""); }
  async function save(e: React.FormEvent) {
    e.preventDefault(); if (!editing || busy) return;
    const limits = [inputLimit, outputLimit];
    if (limits.some(value => value && (!Number.isSafeInteger(Number(value)) || Number(value) <= 0))) { setError(tr("Token limits must be positive whole numbers")); return; }
    const capabilities = { inputTokenLimit: inputLimit ? Number(inputLimit) : null, outputTokenLimit: outputLimit ? Number(outputLimit) : null, supportsVision: vision === "" ? null : vision === "true" };
    setBusy(true); setError("");
    try { if (editing === "new") await api.post(path,{id:id.trim(), ...(name.trim() ? {name:name.trim()} : {}), ...Object.fromEntries(Object.entries(capabilities).filter(([, value]) => value !== null))});
      else {
        const changed = capabilities.inputTokenLimit !== (editing.inputTokenLimit ?? null) || capabilities.outputTokenLimit !== (editing.outputTokenLimit ?? null) || capabilities.supportsVision !== (editing.supportsVision ?? null);
        await api.patch(`${path}/${encodeURIComponent(editing.id)}`,{name:name.trim(), ...(changed ? capabilities : {})});
      }
      setEditing(null); models.reload();
    } catch (e) { setError(e instanceof Error ? tr(e.message) : tr("Could not save model")); } finally { setBusy(false); }
  }
  async function remove(row: Row) {
    if (busy || reviewLock.current) return;
    const target = {...row};
    reviewLock.current = true;
    const accepted = await confirmation.confirm({title:tr("Delete manual model?"),description:tr("Remove this manual catalog entry. Upstream models are not deleted."),resource:`${providerId} / ${target.name ?? target.id} / ${target.id}`,action:tr("Delete"),danger:true});
    reviewLock.current = false;
    if (!accepted) return;
    row = target;
    setBusy(true); setError("");
    try { await api.delete(`${path}/${encodeURIComponent(row.id)}`); models.reload(); }
    catch (e) { setError(e instanceof Error ? tr(e.message) : tr("Could not delete model")); } finally { setBusy(false); }
  }
  async function configure(row: Row) {
    setBusy(true); setError("");
    try { const result = await api.get<{model:Metadata}>(`/api/model-metadata?${new URLSearchParams({provider:providerId,modelId:row.id})}`); setMetadata(result.model); }
    catch { setError(tr("Could not load model configuration")); } finally { setBusy(false); }
  }
  const eligibleAccounts = (accounts ?? []).filter(a => a.isActive && a.modelDiscoveryEligible === true && /^[A-Za-z0-9-]{1,100}$/.test(a.id));
  const selectedAccount = eligibleAccounts.length === 1 ? eligibleAccounts[0] : eligibleAccounts.find(a => a.id === selectedAccountId) ?? eligibleAccounts[0];
  const accountLabel = (a: DiscoveryAccount) => a.name?.trim() || a.id.slice(0, 8);
  const nativeRows = models.status === "ok" && Array.isArray(models.data.discovery)
    ? models.data.discovery.filter(d => eligibleAccounts.some(a => a.id === d.connectionId))
    : undefined;
  async function syncAccountModels(accountId: string, native = false) {
    if (syncLock.current || busy || models.status !== "ok" || models.stale || models.pending || !eligibleAccounts.some(a => a.id === accountId)) return;
    syncLock.current = true;
    setSyncingAccountId(accountId); setSyncStatus(null);
    try {
      const res = await api.post<{ success?: boolean; syncedModels?: number }>(`/api/providers/${encodeURIComponent(accountId)}/sync-models`, native ? {} : undefined);
      if (res?.success === true && typeof res.syncedModels === "number") {
        setSyncStatus({ tone: "ok", text: `${tr("Account catalog updated.")} (${res.syncedModels})` });
        models.reload();
      } else {
        setSyncStatus({ tone: "bad", text: tr("Could not confirm the catalog update.") });
      }
    } catch {
      setSyncStatus({ tone: "bad", text: tr("Catalog update was not completed.") });
    } finally {
      syncLock.current = false;
      setSyncingAccountId(null);
    }
  }
  const capability = models.status === "ok" ? models.data.modelDiscovery : undefined;
  return <section className="card provider-models" style={{marginTop:16}}><div className="section-head"><h2>{tr("Models")}</h2><button type="button" className="btn-add" onClick={()=>edit("new")}>{tr("Add model")}</button></div>
    {confirmation.dialog}<ReadFreshness resource="Provider models" state={models}/><p className="muted">{tr("Saving a model does not verify upstream availability.")}</p>
    {models.status === "ok" && accounts !== undefined && nativeRows === undefined && (
      capability === "unsupported"
        ? <p className="muted">{tr("Model discovery is not supported for this provider.")}</p>
        : (capability === "supported" || capability === "may-refresh-credentials") && (
          eligibleAccounts.length === 0
            ? <p className="muted">{tr("No eligible active account in this workspace.")}</p>
            : <div className="stack-form" style={{marginBottom:12}}>
                <div className="row-actions" style={{alignItems:"end"}}>
                  {eligibleAccounts.length > 1
                    ? <label>{tr("Catalog account")}<PanelSelect value={selectedAccount?.id ?? ""} onValueChange={setSelectedAccountId}
                        disabled={syncingAccountId !== null} options={eligibleAccounts.map(a => ({ value: a.id, label: accountLabel(a) }))} /></label>
                    : selectedAccount && <span>{tr("Catalog account")}: <strong>{accountLabel(selectedAccount)}</strong></span>}
                  <button type="button" className="btn-ghost" disabled={busy || models.stale || models.pending || syncingAccountId !== null || !selectedAccount} onClick={()=>{if(selectedAccount) void syncAccountModels(selectedAccount.id, false);}}>{tr(syncingAccountId ? "Fetching models…" : "Fetch Models")}</button>
                </div>
                <p className="muted">{tr("Fetch updates one account’s catalog. The inventory below is provider-wide and does not verify inference.")}</p>
                {capability === "may-refresh-credentials" && <p className="muted">{tr("Fetching may refresh and save this account’s credentials.")}</p>}
              </div>
        )
    )}
    {models.status === "ok" && nativeRows !== undefined && (
      <div aria-label={tr("Native model discovery")} style={{marginBottom:12}}>
        <p className="muted">{tr("Automatic account-scoped discovery · Anthropic Models API · catalog presence is not a generation test")}</p>
        {capability === "may-refresh-credentials" && nativeRows.length > 0 && <p className="muted">{tr("Fetching may refresh and save this account’s credentials.")}</p>}
        {nativeRows.length === 0 && <p className="muted">{tr("No eligible active account in this workspace.")}</p>}
        {nativeRows.map(d => <div key={d.connectionId} className="row-actions" style={{marginTop:6}}><span><code>{d.connectionId.slice(-8)}</code> · {d.state ?? tr("unknown")} · {d.count ?? tr("unknown")} {tr("detected")}{d.detectedAt ? ` · ${d.detectedAt}` : ""}{d.error ? ` · ${d.error}` : ""}</span> <button type="button" className="btn-ghost" disabled={busy || syncingAccountId !== null} onClick={()=>void syncAccountModels(d.connectionId, true)}>{tr(syncingAccountId === d.connectionId ? "Fetching models…" : "Refresh catalog")}</button></div>)}
      </div>
    )}
    {syncStatus && <p role={syncStatus.tone === "ok" ? "status" : "alert"} className={syncStatus.tone === "ok" ? "ok" : "bad"}>{syncStatus.text}</p>}
    <label>{tr("Search models")}<input type="search" value={search} onChange={e=>setSearch(e.target.value)} /></label>
    {error && <p role="alert" className="bad">{error}</p>}
    {models.status === "loading" && <p role="status">{tr("Loading models")}</p>}
    {models.status === "error" && <p role="alert">{tr("Could not load models")} <button type="button" className="btn-ghost" onClick={models.reload}>{tr("Retry")}</button></p>}
    {models.status === "ok" && <ul className="provider-model-list">{providerModelGroups(models.data.models, search).map(({row, aliases}) => {
      const renderModel = (item: Row) => <div className="provider-model-row" key={item.id} data-model-id={item.id}>
        <div><ModelName id={item.id} name={rowName(item)} />
          <div className="muted">{tr(item.origin.endsWith("-registry") ? "built-in" : item.origin)}
            {item.apiFormat && <> · {item.apiFormat}</>}{item.type && <> · {item.type}</>}
            {item.context_length != null && <> · {item.context_length.toLocaleString()}</>}
            {item.capabilities?.vision && <> · {tr("Vision")}</>}{item.capabilities?.tool_calling && <> · {tr("Tools")}</>}
            {(item.capabilities?.thinking || item.capabilities?.reasoning) && <> · {tr("Reasoning")}</>}
          </div>
          {item.manualOverlay && <p className="muted">{tr("A legacy manual record also exists for this model. It may affect catalog metadata; this row cannot be edited or deleted here.")}</p>}
        </div>
        <span>{tr("Effort")}: {!item.type || item.type === "chat" || item.type === "text" ? item.fixedEffort ?? effortRange(item.capabilities?.effort_tiers) : "—"}</span>
        <div className="row-actions">
          <button type="button" className="btn-ghost" disabled={busy} onClick={()=>configure(item)}>{tr("Configure")}</button>
          {(!item.type || item.type === "chat") && models.data.prefix && <button type="button" className="btn-ghost" onClick={()=>{setProbe(item);setProbeResult("");}}>{tr("Test model")}</button>}
          {item.origin === "manual" && <><button type="button" className="btn-ghost" disabled={busy} onClick={()=>edit(item)}>{tr("Edit")}</button><button type="button" className="btn-danger" disabled={busy} onClick={()=>remove(item)}>{tr("Delete")}</button></>}
        </div>
      </div>;
      return <li key={row.id}>{renderModel(row)}{aliases.length > 0 && <details><summary>{tr("Effort aliases")} ({aliases.length})</summary>{aliases.map(renderModel)}</details>}</li>;
    })}</ul>}
    <Modal open={editing !== null} onOpenChange={open=>{if(!open&&!busy)setEditing(null);}} title={tr(editing === "new" ? "Add model" : "Edit model")}>
      <form className="stack-form" onSubmit={save}>
        <label>{tr("Model ID")}<input value={id} onChange={e=>setId(e.target.value)} disabled={editing !== "new" || busy} required maxLength={200} /></label>
        <label>{tr("Display name")}<input value={name} onChange={e=>setName(e.target.value)} required={editing !== "new"} maxLength={200} /></label>
        <label>{tr("Input token limit")}<input type="number" min="1" step="1" value={inputLimit} onChange={e=>setInputLimit(e.target.value)} disabled={busy} /></label>
        <label>{tr("Output token limit")}<input type="number" min="1" step="1" value={outputLimit} onChange={e=>setOutputLimit(e.target.value)} disabled={busy} /></label>
        <label>{tr("Vision support")}<PanelSelect value={vision} onValueChange={setVision} disabled={busy}
          options={[{ value: "", label: tr("Default") }, { value: "true", label: tr("Yes") }, { value: "false", label: tr("No") }]} /></label>
        {error && <p role="alert">{error}</p>}<button className="btn-add" disabled={busy}>{tr("Save model")}</button>
      </form>
    </Modal>
    <Modal open={metadata !== null} onOpenChange={open=>{if(!open)setMetadata(null);}} title={tr("Configure model")}>
      {metadata && <ModelEditor model={metadata} onSaved={()=>models.reload()} onClose={()=>setMetadata(null)} />}
    </Modal>
    <Modal open={probe !== null} onOpenChange={open=>{if(!open && !testing){setProbe(null);setProbeResult("");}}} title={tr("Test model")}>
      {probe && models.status === "ok" && <form className="stack-form" onSubmit={runProbe}><p><code>{models.data.prefix}/{probe.id}</code></p><p>{tr("This sends a real request and may incur usage charges.")}</p><button className="btn-add" disabled={testing}>{tr("Run test")}</button>{probeResult && <p role="status">{probeResult}</p>}</form>}
    </Modal>
  </section>;
}
