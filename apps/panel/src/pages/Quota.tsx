import { modelLookup } from "../lib/modelLookup.ts";
import { ModelName, useModelNames } from "../components/ModelName.tsx";
import {useConfirmation} from '../components/ConfirmationDialog';
import {canRedeemCredit,redemptionOutcome} from '../lib/banked-reset';
import {creditIdentity,beginCreditAttempt,readCreditAttempts,settleCreditAttempt} from '../lib/banked-reset-ledger';
import { quotaResetLabel } from "../lib/quota-reset-label";
import { nextTabIndex } from "../lib/tab-navigation";
import { ReadFreshness } from "../components/OperationalUI";
import { ReloadButton } from "../components/PanelControls.tsx";
import { PanelSelect } from "../components/PanelSelect.tsx";
import { usePreferences } from "../lib/preferences.tsx";
import { useContext, useEffect, useMemo, useRef, useState } from "react";
import { Link, UNSAFE_DataRouterContext, useBlocker, useSearchParams } from "react-router-dom";

export type QuotaView = "accounts" | "pools";
export const quotaView = (value: string | null): QuotaView => value === "pools" ? "pools" : "accounts";
export function QuotaWorkspaceTabs({ view, onChange, count }: { view: QuotaView; onChange: (view: QuotaView) => void; count: number | null }) {
  const tr = useQuotaTranslator();
  const views: QuotaView[] = ["accounts", "pools"];
  return <div className="tabs quota-workspace-tabs" role="tablist" aria-label={tr("Quota workspaces")}>
    {views.map((item, index) => <button key={item} id={`quota-tab-${item}`} role="tab" type="button" className={view === item ? "tab active" : "tab"} aria-selected={view === item} aria-controls={`quota-panel-${item}`} tabIndex={view === item ? 0 : -1} onClick={() => onChange(item)} onKeyDown={e => {
      const nextIndex = nextTabIndex(e.key, index, views.length);
      if (nextIndex === null) return;
      e.preventDefault();
      const next = views[nextIndex];
      onChange(next);
      document.getElementById(`quota-tab-${next}`)?.focus();
    }}>{tr(item === "accounts" ? "Account Quota" : "Shared Pools")}{item === "pools" && count !== null ? ` (${count})` : ""}</button>)}
  </div>;
}
import { toast } from "sonner";
import { Pagination } from "../components/Pagination.tsx";
import { ProviderIcon } from "../components/ProviderIcon.tsx";
import { Modal } from "../lib/actions.tsx";
import { paginationState } from "../lib/pagination.ts";
import { api, ApiError } from "../lib/api.ts";
import { Meter } from "../lib/charts.tsx";
import { DASH, int, providerLabel, when } from "../lib/format.ts";
import type { ProviderInfo, QuotaRow, QuotaWindow } from "../lib/types.ts";
import { useFetch } from "../lib/useFetch.ts";
import "./quota.css";
import { beginPoolWrite, poolWriteBlocked, poolWriteStorage, settlePoolWrite } from "../lib/pool-write-guard.ts";

const quotaId: Record<string, string> = {
    "Pool creation was not confirmed. Draft preserved; do not submit again.": "Pembuatan pool belum terkonfirmasi. Draf dipertahankan; jangan kirim lagi.",
    "Pool name (e.g. team-alpha)": "Nama pool (mis. tim-alfa)",
    "Account Quota": "Kuota Akun", "Shared Pools": "Pool Bersama", "Quota workspaces": "Ruang kerja kuota", "Pool name": "Nama pool", "Primary account": "Akun utama", "Choose an account": "Pilih akun", "Create pool": "Buat pool", "Reload pools": "Muat ulang pool", "Search pools": "Cari pool", "Retry accounts": "Coba lagi akun", "Retry pools": "Coba lagi pool", "Loading pools…": "Memuat pool…", "Loading accounts…": "Memuat akun…", "No shared pools yet.": "Belum ada pool bersama.", "Members": "Anggota", "Disabled": "Dinonaktifkan", "Account identity unavailable": "Identitas akun tidak tersedia", "Selected account unavailable": "Akun pilihan tidak tersedia", "Delete shared pool?": "Hapus pool bersama?", "Delete pool": "Hapus pool", "Cancel": "Batal", "Delete": "Hapus", "Discard pool draft?": "Buang draf pool?", "Keep editing": "Lanjutkan mengedit", "Discard draft": "Buang draf",
    "Pool definitions are not upstream remaining quota. Account tag and search filters do not apply here.": "Definisi pool bukan sisa kuota upstream. Filter tag dan pencarian akun tidak berlaku di sini.",
    "Unable to load pools. Retry pools.": "Tidak dapat memuat pool. Coba lagi pool.", "Stale pool definitions shown.": "Menampilkan definisi pool lama.",
    "Unable to load account inventory. Pool definitions remain available.": "Tidak dapat memuat inventaris akun. Definisi pool tetap tersedia.",
    "Leaving Quota will discard the unsaved pool draft. Switching workspaces preserves it.": "Meninggalkan Kuota akan membuang draf pool yang belum disimpan. Beralih ruang kerja mempertahankannya.",
    "Remove this pool definition and its managed routing combos? This does not delete the account.": "Hapus definisi pool ini dan kombo routing terkelolanya? Akun tidak dihapus.",
    "Group accounts into named quota-share pools (auto-minting quotaShared-* routing combos).": "Kelompokkan akun dalam pool kuota bernama (membuat kombo routing quotaShared-* otomatis).",
    "Pool created; list reloaded.": "Pool dibuat; daftar dimuat ulang.", "Pool removed; list reloaded.": "Pool dihapus; daftar dimuat ulang.",
    "Pool created. Verifying pool list…": "Pool dibuat. Memverifikasi daftar pool…", "Pool removed. Verifying pool list…": "Pool dihapus. Memverifikasi daftar pool…",
    "Pool created, but list could not be verified. Retry pools.": "Pool dibuat, tetapi daftar belum dapat diverifikasi. Coba lagi pool.", "Pool removed, but list could not be verified. Retry pools.": "Pool dihapus, tetapi daftar belum dapat diverifikasi. Coba lagi pool.",
    "Unable to create pool. Draft preserved; check accounts and retry.": "Tidak dapat membuat pool. Draf dipertahankan; periksa akun dan coba lagi.", "Unable to remove pool. List preserved.": "Tidak dapat menghapus pool. Daftar dipertahankan.",
    "Selected account is unavailable. Choose an account again; draft preserved.": "Akun pilihan tidak tersedia. Pilih akun lagi; draf dipertahankan.",
  "Filter by tag": "Filter berdasarkan tag", "Apply tag filter": "Terapkan filter tag", "Clear tag filter": "Hapus filter tag",
  "Hide providers": "Sembunyikan penyedia", "Show providers": "Tampilkan penyedia", "No matching providers.": "Tidak ada penyedia yang cocok.",
  "Quota not provided": "Kuota tidak diberikan", "Catalog only; not proof of availability": "Hanya katalog; bukan bukti ketersediaan",
  "Selected": "Dipilih", "Remaining unknown": "Sisa tidak diketahui", "Reset": "Reset",
  "Fresh": "Terbaru", "Cached": "Cache", "Stale": "Data lama", "Freshly checked": "Baru diperiksa",
  "Updated": "Diperbarui", "Time unknown": "Waktu tidak diketahui", "Quota unavailable": "Kuota tidak tersedia", "More quota windows": "Jendela kuota lainnya",
  "Token": "Token", "valid": "valid", "expired": "kedaluwarsa", "expiring": "akan kedaluwarsa", "refreshing": "sedang diperbarui", "refreshable": "dapat diperbarui",
  "Credit": "Kredit", "Unknown": "Tidak diketahui", "Observed": "Teramati", "Account cooldown": "Jeda akun", "Model cooldowns (this process only)": "Jeda model (hanya proses ini)",
  "Banked reset credits": "Kredit reset tersimpan", "Redeem reset": "Gunakan reset", "Reset credits": "Kredit reset",
};
function useQuotaTranslator() {
  const { t, language } = usePreferences();
  return (text: string, values?: Record<string, string | number>) => language === "id" && quotaId[text] ? quotaId[text] : t(text, values);
}

interface NodeInfo {
  id: string;
  name: string;
  prefix: string | null;
}

type Live = { busy?: boolean; data?: unknown; error?: string; previousWindows?: QuotaWindow[]; checkedAt?: string; snapshotAt?: string | null };

const fmtPct = (pct?: number | null) => {
  if (pct == null || Number.isNaN(pct)) return DASH;
  if (pct > 0 && pct < 1) return `${pct.toFixed(2)}%`;
  if (pct > 99 && pct < 100) return `${pct.toFixed(1)}%`;
  return `${Math.round(pct)}%`;
};

const fmtUsedLimit = (w: { used?: number | null; total?: number | null; remaining?: number | null }) => {
  if (w.used != null && w.total != null) {
    // Antigravity reports synthetic 0..1000 fraction units; show remaining/total or hide synthetic 1000 when percentage is already shown.
    if (w.total === 1000 && w.remaining == null) return `${int(w.used)} / 1,000 pts`;
    if (w.remaining != null && w.total >= 10000) return `${int(w.used)} / ${int(w.total)} (${int(w.remaining)} left)`;
    return `${int(w.used)} / ${int(w.total)}`;
  }
  if (w.remaining != null) return `${int(w.remaining)} left`;
  return DASH;
};

function QuotaPoolLeaveModal({ dirty }: { dirty: boolean }) {
  const tr = useQuotaTranslator();
  const blocker = useBlocker(({ currentLocation, nextLocation }) => dirty && currentLocation.pathname !== nextLocation.pathname);
  return (
      <Modal open={blocker.state === "blocked"} onOpenChange={open => { if (!open && blocker.state === "blocked") blocker.reset(); }} title={tr("Discard pool draft?")} description={tr("Leaving Quota will discard the unsaved pool draft. Switching workspaces preserves it.")}>
        <div className="row-actions"><button className="btn-ghost" onClick={() => blocker.state === "blocked" && blocker.reset()}>{tr("Keep editing")}</button><button className="btn-danger" onClick={() => blocker.state === "blocked" && blocker.proceed()}>{tr("Discard draft")}</button></div>
      </Modal>
  );
}

export function Quota() {
  const tr = useQuotaTranslator();
  const [params, setParams] = useSearchParams();
  const view = quotaView(params.get("view") ?? params.get("tab"));
  useEffect(() => {
    if (document.activeElement?.getAttribute("role") === "tab" && document.activeElement.id.startsWith("quota-tab-")) document.getElementById(`quota-tab-${view}`)?.focus();
  }, [view]);
  const [poolCountValue, setPoolCountValue] = useState<number | null>(null);
  const [poolDirty, setPoolDirty] = useState(false);
  const hasDataRouter = Boolean(useContext(UNSAFE_DataRouterContext));
  useEffect(() => {
    if (!poolDirty) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [poolDirty]);
  const [tagInput, setTagInput] = useState("");
  const [tag, setTag] = useState("");
  const [selectedProvider, setSelectedProvider] = useState("");
  const state = useFetch<{ providers?: QuotaRow[] }>(`/api/usage/quota${tag ? `?tag=${encodeURIComponent(tag)}` : ""}`);
  const provs = useFetch<{ providers?: ProviderInfo[] }>("/api/providers");
  const nodes = useFetch<{ nodes?: NodeInfo[] }>("/api/provider-nodes");
  const lookup = modelLookup(useModelNames(), nodes.data?.nodes);
  const [live, setLive] = useState<Record<string, Live>>({});
  const [syncingAll, setSyncingAll] = useState(false);
  const [syncSummary, setSyncSummary] = useState<string | null>(null);
  const confirmation = useConfirmation();
  const currentRows = useRef<QuotaRow[]>([]);
  currentRows.current = state.status === "ok" && !state.stale && !state.pending ? state.data.providers ?? [] : [];
  const resetRequest = useRef(0);
  const reviewBusy = useRef(false);
  useEffect(()=>()=>{resetRequest.current++;},[]);
  const uncertainAccounts = useRef(new Set<string>());
  const redeemBusy = useRef(false);
  const storageFailed = useRef(false);
  const [resetCreditTarget, setResetCreditTarget] = useState<QuotaRow | null>(null);
  const [resetCreditState, setResetCreditState] = useState<{
    loading: boolean;
    redeeming: boolean;
    availableCount: number | null;
    credits: Array<{
      selectionToken: string;
      resetType?: string;
      status?: string;
      grantedAt?: string;
      expiresAt?: string | null;
      title?: string;
      description?: string;
    }>;
    error: string | null;
  }>({ loading: false, redeeming: false, availableCount: null, credits: [], error: null });

  async function openResetCredits(row: QuotaRow) {
    if (state.stale || state.pending || redeemBusy.current || reviewBusy.current || row.provider !== "codex" || row.isActive === false) return;
    const request = ++resetRequest.current;
    setResetCreditTarget(Object.freeze({...row}));
    setResetCreditState({ loading: true, redeeming: false, availableCount: null, credits: [], error: null });
    try {
      const res = await api.get<{
        ok: boolean;
        availableCount?: number;
        credits?: Array<{
          selectionToken: string;
          resetType?: string;
          status?: string;
          grantedAt?: string;
          expiresAt?: string | null;
          title?: string;
          description?: string;
        }>;
      }>(`/api/usage/codex-reset-credit?connectionId=${encodeURIComponent(row.connectionId)}`);
      if (request !== resetRequest.current) return;
      if (!res.ok || !Array.isArray(res.credits)) throw new Error(tr("Invalid reset-credit inventory response."));
      const identity = await creditIdentity(row.connectionId, "");
      if (request !== resetRequest.current) return;
      const attempts = readCreditAttempts(sessionStorage, identity.account);
      const unresolved = attempts.find(a=>a.status==='unknown');
      if (storageFailed.current) throw new Error(tr("Safety storage unavailable. Redemption disabled; request diagnostics."));
      if (unresolved || uncertainAccounts.current.has(row.connectionId)) throw new Error(tr("Outcome unknown. Inventory alone cannot prove which attempt succeeded. Redemption is locked for this account in this tab; request diagnostics. Attempt ID:") + " " + (unresolved?.attemptId ?? "unavailable"));
      const credits = [];
      for (const credit of res.credits) {
        const id = await creditIdentity(row.connectionId, credit.selectionToken);
        if (!attempts.some(a=>a.credit===id.credit && a.status==='committed')) credits.push(credit);
      }
      if (request !== resetRequest.current) return;
      setResetCreditState({
        loading: false,
        redeeming: false,
        availableCount: typeof res.availableCount === "number" && Number.isSafeInteger(res.availableCount) && res.availableCount >= 0 ? res.availableCount : null,
        credits,
        error: null,
      });
    } catch (e) {
      if (request !== resetRequest.current) return;
      setResetCreditState({
        loading: false,
        redeeming: false,
        availableCount: null,
        credits: [],
        error: e instanceof Error ? e.message : String(e),
      });
    }
  }

  function closeResetCredits() {
    if (redeemBusy.current || reviewBusy.current) return;
    resetRequest.current++;
    setResetCreditTarget(null);
  }

  async function redeemResetCredit(creditId?: string) {
    if (!resetCreditTarget || redeemBusy.current || reviewBusy.current || uncertainAccounts.current.has(resetCreditTarget.connectionId)) return;
    const selected = creditId ?? resetCreditState.credits[0]?.selectionToken;
    const target = resetCreditTarget;
    if (!selected || !canRedeemCredit({...resetCreditState,provider:target.provider,isActive:target.isActive},selected)) return;
    const request = resetRequest.current;
    reviewBusy.current = true;
    const accepted = await confirmation.confirm({title:tr("Redeem reset"),description:tr("Spend one banked reset credit? This cannot be undone; the upstream service decides which exhausted limit is reset."),resource:`${target.provider} / ${target.name} / ${target.connectionId} · ${resetCreditState.credits.find(c=>c.selectionToken===selected)?.title ?? tr("Rate-limit reset credit")}`,action:tr("Redeem this credit"),danger:true});
    reviewBusy.current = false;
    if (!accepted || request !== resetRequest.current || redeemBusy.current) return;
    const current = currentRows.current.find(r=>r.connectionId===target.connectionId);
    if (!current || current.provider !== "codex" || current.isActive === false) return;
    redeemBusy.current = true;
    setResetCreditState(s => ({ ...s, redeeming: true, error: null }));
    let identity: Awaited<ReturnType<typeof creditIdentity>> | undefined;
    let attemptId: string | undefined;
    let dispatched = false;
    try {
      identity = await creditIdentity(target.connectionId, selected);
      const latest = currentRows.current.find(r=>r.connectionId===target.connectionId);
      if (request !== resetRequest.current || storageFailed.current || !latest || latest.provider !== 'codex' || latest.isActive === false) return;
      // Persist unknown synchronously before dispatch, including auth redirects/unmount.
      const attempt = beginCreditAttempt(sessionStorage, identity);
      attemptId = attempt.attemptId;
      const idempotencyKey = attempt.attemptId;
      dispatched = true;
      const res = await api.post<{ ok: boolean; outcome: string; usage?: unknown; quotaRefreshed?: boolean }>("/api/usage/codex-reset-credit", {
        connectionId: target.connectionId, idempotencyKey, creditId: selected,
      });
      if (redemptionOutcome(res) === "unknown") throw new Error(tr("Unconfirmed redemption response."));
      settleCreditAttempt(sessionStorage, identity, attemptId, 'committed');
      if (request !== resetRequest.current) return;
      try { await api.get(`/api/usage/codex-reset-credit?connectionId=${encodeURIComponent(target.connectionId)}`); } catch { toast.error(tr("Credit redeemed; inventory read-back unavailable. Reload inventory before another review.")); }
      toast.success(res.outcome === "alreadyRedeemed" ? tr("This reset credit was already redeemed.") : tr("Codex confirmed the reset credit was redeemed."));
      if (res.quotaRefreshed !== true) toast.error(tr("Credit redeemed, but quota refresh is unavailable. Check quota separately; do not spend another credit to refresh it."));
      resetRequest.current++;
      setResetCreditTarget(null);
      // Retire potentially stale reset counts, including when the secondary refresh failed.
      setLive(l => ({ ...l, [target.connectionId]: { ...l[target.connectionId], data: res.usage ?? { _stale: true }, checkedAt: new Date().toISOString() } }));
      state.reload();
    } catch (e) {
      // Only these explicit existing server codes prove a rejection, not arbitrary HTTP errors.
      const code = e instanceof ApiError && e.body && typeof e.body === 'object' && 'code' in e.body ? e.body.code : null;
      const rejected = e instanceof ApiError && [400,404,409,503].includes(e.status) && ['invalid_request_body','connection_not_found','codex_provider_required','codex_oauth_required','exclusive_lease_active','redemption_capacity','selected_credit_unavailable','no_credit','nothing_to_reset'].includes(String(code));
      if (rejected && identity && attemptId) {
        try { settleCreditAttempt(sessionStorage, identity, attemptId, 'rejected'); }
        catch { storageFailed.current = true; }
        if (request !== resetRequest.current) return;
        setResetCreditState({loading:false,redeeming:false,credits:[],availableCount:null,error:tr("Redemption rejected. Refresh inventory and review again before retrying.")});
        return;
      }
      if (!dispatched) storageFailed.current = true;
      uncertainAccounts.current.add(target.connectionId);
      if (request !== resetRequest.current) return;
      const msg = tr("Outcome unknown. Do not redeem again. Review this account’s inventory and provider history before taking further action.") + " " + (dispatched ? `${tr("Request diagnostics. Attempt ID:")} ${attemptId}` : tr("Safety storage unavailable. No credit was sent. Redemption disabled; request diagnostics."));
      setResetCreditState(s => ({ ...s, redeeming: false, credits: [], availableCount: null, error: msg }));
      toast.error(msg);
    } finally {
      redeemBusy.current = false;
    }
  }

  const names = useMemo(() => {
    const m = new Map<string, string>();
    for (const p of provs.status === "ok" ? provs.data.providers ?? [] : []) {
      m.set(p.id, p.name ?? p.id);
    }
    for (const n of nodes.status === "ok" ? nodes.data.nodes ?? [] : []) {
      m.set(n.id, n.prefix ? `${n.name} (${n.prefix})` : n.name);
    }
    return m;
  }, [provs, nodes]);

  async function refresh(id: string) {
    const cachedRow = state.status === "ok" ? state.data.providers?.find(r => r.connectionId === id) : undefined;
    const cached = cachedRow?.windows ?? [];
    setLive((l) => {
      const previous = l[id];
      const earlier = mergeWindows(previous?.previousWindows ?? [], cached);
      const priorStale = asRecord(previous?.data)?._stale === true;
      const priorLive = previous?.data === undefined ? [] : toWindows(state.status === "ok" ? state.data.providers?.find(r => r.connectionId === id)?.provider ?? "" : "", previous.data).map(w => ({ ...w, fetchedAt: priorStale ? null : previous.checkedAt ?? null, stale: priorStale }));
      return { ...l, [id]: { ...previous, busy: true, error: undefined, previousWindows: priorStale ? mergeWindows(priorLive, earlier) : mergeWindows(earlier, priorLive) } };
    });
    try {
      const data = await api.get<unknown>(`/api/usage/${encodeURIComponent(id)}`);
      setLive((l) => ({ ...l, [id]: { ...l[id], busy: false, data, checkedAt: new Date().toISOString(), snapshotAt: cachedRow?.fetchedAt ?? null } }));
      state.reload();
      const response = asRecord(data);
      if (response?._stale === true || typeof response?.message === "string") {
        toast.error(String(response._staleReason ?? response.message ?? tr("Quota data is stale")));
      } else toast.success(tr("Account quota refreshed"));
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setLive((l) => ({ ...l, [id]: { ...l[id], busy: false, error: msg } }));
      toast.error(msg);
    }
  }

  async function checkGroup(rows: QuotaRow[]) {
    const checkable = rows.filter((r) => r.quotaSupported !== false && r.isActive !== false);
    if (checkable.length === 0) return;
    for (const r of checkable) await refresh(r.connectionId);
  }

  async function syncAllNow() {
    setSyncingAll(true);
    setSyncSummary(null);
    try {
      const res = await api.post<{ succeeded?: number; total?: number; failed?: number }>("/api/usage/provider-limits");
      const msg = tr(res?.failed ? "Synced {0}/{1} accounts ({2} failed)." : "Synced {0}/{1} accounts.", {0: res?.succeeded ?? 0, 1: res?.total ?? 0, 2: res?.failed ?? 0});
      setSyncSummary(msg);
      toast.success(msg);
      state.reload();
    } catch (e) {
      const msg = tr("Sync failed: {0}", { 0: e instanceof Error ? e.message : String(e) });
      setSyncSummary(msg);
      toast.error(msg);
    } finally {
      setSyncingAll(false);
    }
  }

  return (
    <div className="page quota-page">
      {confirmation.dialog}
      <ReadFreshness state={state} />
      <h1>{tr("Quota")}</h1>
      <p className="muted">{tr("Choose a provider to explore account allowances, model windows, and reset times. Quotas are cached until refreshed.")}</p>
      <QuotaWorkspaceTabs view={view} count={poolCountValue} onChange={next => { const query = new URLSearchParams(params); query.set("view", next); query.delete("tab"); setParams(query); }} />
      <section id="quota-panel-accounts" role="tabpanel" aria-labelledby="quota-tab-accounts" hidden={view !== "accounts"}>
      <div className="toolbar">
        <button type="button" className="btn-add" disabled={syncingAll} onClick={syncAllNow}>
          {syncingAll ? tr("Syncing all…") : tr("Sync all quotas")}
        </button>
        <ReloadButton label={tr("Reload cached view")} disabled={state.pending} onClick={state.reload} />
        {syncSummary && <span className="muted">{syncSummary}</span>}
      </div>
      <form className="toolbar" onSubmit={e => { e.preventDefault(); setTag(tagInput.trim()); }}>
        <input type="search" aria-label={tr("Filter by tag")} placeholder={tr("Filter by tag")} maxLength={64} value={tagInput} onChange={e => setTagInput(e.target.value)} />
        <button type="submit" className="btn-ghost" aria-label={tr("Apply tag filter")}>{tr("Apply tag filter")}</button>
        <button type="button" className="btn-ghost" onClick={() => { setTagInput(""); setTag(""); }}>{tr("Clear tag filter")}</button>
      </form>
      {state.status === "loading" && <p>{tr("Loading...")}</p>}
      {state.status === "error" && <p className="bad">{state.error.message}</p>}
      {state.status === "ok" && !state.data.providers?.length && <p className="muted">{tag ? tr("No matching accounts.") : tr("No accounts connected.")}</p>}
      {state.status === "ok" && <QuotaBrowser lookup={lookup} rows={state.data.providers ?? []} names={names} live={live} syncingAll={syncingAll} onRefresh={refresh} onCheckGroup={checkGroup} selectedProvider={selectedProvider} onSelectProvider={setSelectedProvider} onOpenResetCredits={openResetCredits} />}
      </section>
      <section id="quota-panel-pools" role="tabpanel" aria-labelledby="quota-tab-pools" hidden={view !== "pools"}>
        <QuotaPoolsSection active={view === "pools"} onCount={setPoolCountValue} onDirty={setPoolDirty} />
      </section>
      {hasDataRouter && <QuotaPoolLeaveModal dirty={poolDirty} />}
      <Modal
        open={resetCreditTarget !== null}
        onOpenChange={(open) => {
          if (!open) closeResetCredits();
        }}
        title={tr("Codex Banked Reset Credits")}
        description={
          resetCreditTarget
            ? `${resetCreditTarget.name} (${resetCreditTarget.connectionId.slice(0, 8)})`
            : ""
        }
      >
        {resetCreditTarget && (
          <div className="stack-form">
            <p className="muted" style={{ margin: 0 }}>
              {tr("Availability and reset eligibility are determined by Codex. Redeeming spends one credit and cannot be undone. A reset does not guarantee all quota windows are cleared.")}
            </p>
            <div className="card" style={{ padding: 12 }}>
              <div>
                {tr("Available banked resets")}: <strong>{resetCreditState.availableCount ?? tr("Unknown")}</strong>
              </div>
              {resetCreditState.loading && (
                <p className="muted" style={{ margin: "8px 0 0" }}>{tr("Querying upstream reset-credit inventory…")}</p>
              )}
              {resetCreditState.error && (
                <p className="bad" style={{ margin: "8px 0 0" }}>{resetCreditState.error}</p>
              )}
              {!resetCreditState.loading && resetCreditState.credits.length > 0 && (
                <div style={{ display: "grid", gap: 8, marginTop: 10 }}>
                  {resetCreditState.credits.map((c) => (
                    <div
                      key={c.selectionToken}
                      className="card"
                      style={{ padding: "8px 12px", display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}
                    >
                      <div>
                        <strong>{c.title ?? c.resetType ?? tr("Rate-limit reset credit")}</strong>
                        {c.description && <div className="muted">{c.description}</div>}
                        <small className="muted">
                          {c.expiresAt ? `${tr("Expires")}: ${when(c.expiresAt)}` : tr("No expiration reported")}
                        </small>
                      </div>
                      <button
                        type="button"
                        className="btn-add"
                        disabled={resetCreditState.redeeming || !!resetCreditState.error}
                        onClick={() => void redeemResetCredit(c.selectionToken)}
                      >
                        {resetCreditState.redeeming ? tr("Redeeming…") : tr("Redeem this credit")}
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
            <div className="row-actions">
              <button
                type="button"
                className="btn-add"
                disabled={resetCreditState.loading || resetCreditState.redeeming || !!resetCreditState.error || !resetCreditState.credits.length}
                onClick={() => void redeemResetCredit()}
              >
                {resetCreditState.redeeming ? tr("Redeeming…") : tr("Redeem earliest expiring credit")}
              </button>
              <button
                type="button"
                className="btn-ghost"
                disabled={resetCreditState.loading || resetCreditState.redeeming}
                onClick={() => void openResetCredits(resetCreditTarget)}
              >
                {tr("Refresh inventory")}
              </button>
              <button type="button" className="btn-ghost" onClick={closeResetCredits}>
                {tr("Close")}
              </button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}

interface QuotaPoolItem {
  id: string;
  name: string;
  connectionId: string;
  connectionIds?: string[];
  exclusive?: boolean;
}

type PoolAccount = { id: string; provider: string; name?: string | null; isActive?: boolean };
type PoolsResponse = { pools?: QuotaPoolItem[]; total?: number };
export function poolCount(data: PoolsResponse | null): number | null {
  if (!data || !Array.isArray(data.pools)) return null;
  return Number.isSafeInteger(data.total) && data.total! >= 0 ? data.total! : data.pools.length;
}
export function poolTarget(accounts: PoolAccount[], id: string): PoolAccount | null {
  return accounts.find(c => c.id === id && c.isActive !== false) ?? null;
}

export function QuotaPoolsSection({ active, onCount, onDirty }: { active: boolean; onCount: (count: number | null) => void; onDirty: (dirty: boolean) => void }) {
  const tr = useQuotaTranslator();
  const [snapshot, setSnapshot] = useState<PoolsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [accounts, setAccounts] = useState<PoolAccount[]>([]);
  const [inventoryStatus, setInventoryStatus] = useState<"loading" | "ok" | "error">("loading");
  const [poolName, setPoolName] = useState("");
  const [connId, setConnId] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(8);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const [unresolvedCreate, setUnresolvedCreate] = useState(() => poolWriteBlocked(poolWriteStorage()));
  const [deleting, setDeleting] = useState<QuotaPoolItem | null>(null);
  const poolGeneration = useRef(0);
  const inventoryGeneration = useRef(0);
  const [notice, setNotice] = useState<string | null>(null);
  useEffect(() => onDirty(!!poolName || !!connId), [poolName, connId, onDirty]);
  useEffect(() => { onCount(error || loading ? null : poolCount(snapshot)); }, [snapshot, error, loading, onCount]);
  useEffect(() => () => { poolGeneration.current++; inventoryGeneration.current++; }, []);

  async function readPools(verify?: (pools: QuotaPoolItem[]) => boolean) {
    const generation = ++poolGeneration.current;
    setLoading(true); setError(null);
    try {
      const result = await api.get<PoolsResponse>("/api/quota/pools");
      if (!Array.isArray(result.pools)) throw new Error(tr("Invalid pool list response"));
      if (generation !== poolGeneration.current) return false;
      setSnapshot(result); return verify ? verify(result.pools) : true;
    } catch {
      if (generation === poolGeneration.current) setError(tr("Unable to load pools. Retry pools."));
      return false;
    } finally { if (generation === poolGeneration.current) setLoading(false); }
  }
  async function readAccounts() {
    const generation = ++inventoryGeneration.current;
    setInventoryStatus("loading");
    try {
      const result = await api.get<{ connections?: PoolAccount[] }>("/api/connections");
      if (!Array.isArray(result.connections)) throw new Error(tr("Invalid account inventory"));
      if (generation !== inventoryGeneration.current) return null;
      // Keep only the account identity fields needed by this form, never credentials.
      const inventory = result.connections.map(c => ({ id: c.id, name: c.name, provider: c.provider, isActive: c.isActive }));
      setAccounts(inventory); setInventoryStatus("ok"); return inventory;
    } catch {
      if (generation === inventoryGeneration.current) setInventoryStatus("error");
      return null;
    }
  }
  useEffect(() => { void readPools(); }, []);
  useEffect(() => {
    if (active) void readAccounts();
    else inventoryGeneration.current++;
  }, [active]);

  async function createPoolNow(e: React.FormEvent) {
    e.preventDefault();
    if (lock.current || unresolvedCreate || inventoryStatus !== "ok" || !poolName.trim() || !poolTarget(accounts, connId)) return;
    // Freeze intent before any awaited read. Never substitute another account.
    const intent = { name: poolName.trim(), connectionId: connId, connectionIds: [connId] };
    lock.current = true; setBusy(true); setNotice(null);
    let attempt: string | null = null;
    const writeStore = poolWriteStorage();
    try {
      const current = await readAccounts();
      if (!current || !poolTarget(current, intent.connectionId)) { setNotice("Selected account is unavailable. Choose an account again; draft preserved."); return; }
      attempt = crypto.randomUUID();
      if (!beginPoolWrite(writeStore, attempt)) {
        setUnresolvedCreate(true);
        setNotice("Pool creation was not confirmed. Draft preserved; do not submit again.");
        return;
      }
      const created = await api.post<{ pool?: QuotaPoolItem }>("/api/quota/pools", intent);
      if (typeof created?.pool?.id !== "string" || !created.pool.id.trim()) {
        setUnresolvedCreate(true);
        setNotice("Pool creation was not confirmed. Draft preserved; do not submit again.");
        return;
      }
      setUnresolvedCreate(!settlePoolWrite(writeStore, attempt));
      setPoolName(""); setConnId("");
      setNotice("Pool created. Verifying pool list…");
      const verified = await readPools(pools => !!created.pool?.id && pools.some(p => p.id === created.pool!.id && p.connectionId === intent.connectionId));
      setNotice(verified ? "Pool created; list reloaded." : "Pool created, but list could not be verified. Retry pools.");
    } catch (error) {
      const rejected = error instanceof ApiError && [400, 404, 409, 422].includes(error.status);
      const cleared = rejected && attempt !== null && settlePoolWrite(writeStore, attempt);
      setUnresolvedCreate(!cleared);
      setNotice(cleared ? "Unable to create pool. Draft preserved; check accounts and retry." : "Pool creation was not confirmed. Draft preserved; do not submit again.");
      await readAccounts();
    } finally { lock.current = false; setBusy(false); }
  }
  async function removePool() {
    if (!deleting || lock.current) return;
    const intent = deleting;
    lock.current = true; setBusy(true); setNotice(null);
    try {
      await api.delete(`/api/quota/pools/${encodeURIComponent(intent.id)}`);
      setDeleting(null);
      setNotice("Pool removed. Verifying pool list…");
      const verified = await readPools(pools => !pools.some(p => p.id === intent.id));
      setNotice(verified ? "Pool removed; list reloaded." : "Pool removed, but list could not be verified. Retry pools.");
    } catch { setNotice("Unable to remove pool. List preserved."); }
    finally { lock.current = false; setBusy(false); }
  }
  const pools = snapshot?.pools ?? [];
  const filtered = pools.filter(p => `${p.name} ${p.id}`.toLowerCase().includes(search.trim().toLowerCase()));
  const result = paginationState(filtered.length, pageSize, page);
  const visible = filtered.slice((result.page - 1) * pageSize, result.page * pageSize);
  const identity = (id: string) => {
    const account = accounts.find(c => c.id === id);
    return account ? `${account.name || account.id} (${account.provider})` : `${tr("Account identity unavailable")} · ${id}`;
  };
  return <div className="quota-pools-workspace">
    <p className="muted">{tr("Group accounts into named quota-share pools (auto-minting quotaShared-* routing combos).")}</p>
    <p className="muted">{tr("Pool definitions are not upstream remaining quota. Account tag and search filters do not apply here.")}</p>
    <div className="toolbar"><ReloadButton label={tr("Reload pools")} disabled={loading || busy} onClick={() => void readPools()} /><input type="search" aria-label={tr("Search pools")} placeholder={tr("Search pools")} value={search} onChange={e => { setSearch(e.target.value); setPage(1); }} /></div>
    {loading && <p role="status">{tr("Loading pools…")}</p>}
    {error && <p role="alert" className="bad">{tr(error)} {snapshot && tr("Stale pool definitions shown.")}</p>}
    {error && <button type="button" className="btn-ghost" disabled={loading || busy} onClick={() => void readPools()}>{tr("Retry pools")}</button>}
    {inventoryStatus === "loading" && <p role="status">{tr("Loading accounts…")}</p>}
    {inventoryStatus === "error" && <p className="bad" role="alert">{tr("Unable to load account inventory. Pool definitions remain available.")}</p>}
    <button type="button" className="btn-ghost" disabled={inventoryStatus === "loading" || busy} onClick={() => void readAccounts()}>{tr("Retry accounts")}</button>
    {inventoryStatus === "ok" && !accounts.length && <p>{tr("No accounts connected.")} <Link to="/providers">{tr("Providers")}</Link></p>}
    <form onSubmit={createPoolNow} className="stack-form quota-pool-form">
      <label>{tr("Pool name")}<input type="text" aria-label={tr("Pool name")} placeholder={tr("Pool name (e.g. team-alpha)")} value={poolName} onChange={e => setPoolName(e.target.value)} disabled={busy} /></label>
      <label>{tr("Primary account")}<PanelSelect label={tr("Primary account")} value={connId} onValueChange={setConnId}
        disabled={busy || inventoryStatus !== "ok" || !accounts.length} options={[
          { value: "", label: tr("Choose an account") },
          ...(connId && !accounts.some(c => c.id === connId) ? [{ value: connId, label: tr("Selected account unavailable"), disabled: true }] : []),
          ...accounts.map(c => ({ value: c.id, disabled: c.isActive === false,
            label: `${c.name || c.id} (${c.provider})${c.isActive === false ? ` · ${tr("Disabled")}` : ""}` })),
        ]} /></label>
      <div className="row-actions"><button type="submit" className="btn-add" disabled={busy || unresolvedCreate || inventoryStatus !== "ok" || !poolName.trim() || !poolTarget(accounts, connId)}>{tr("Create pool")}</button></div>
    </form>
    {(notice || unresolvedCreate) && <p role="status">{tr(notice ?? "Pool creation was not confirmed. Draft preserved; do not submit again.")}</p>}
    {!loading && !error && !pools.length && <p className="muted">{tr("No shared pools yet.")}</p>}
    {visible.map(p => <div key={p.id} className="card quota-pool-row"><div><strong>{p.name}</strong> · <code>{p.id.slice(0, 8)}</code><div className="muted">{tr("Primary account")}: {identity(p.connectionId)}</div>{p.connectionIds && <div className="muted">{tr("Members")}: {p.connectionIds.map(identity).join(", ")}</div>}</div><button type="button" className="btn-danger" disabled={busy} onClick={() => setDeleting({ ...p })}>{tr("Delete")}</button></div>)}
    {snapshot && <Pagination total={result.total} page={result.page} pageSize={pageSize} onPageChange={setPage} onPageSizeChange={setPageSize} itemLabel="pool" />}
    <Modal open={deleting !== null} title={tr("Delete shared pool?")} description={deleting ? `${deleting.name} · ${deleting.id}` : ""} onOpenChange={open => { if (!open && !lock.current) { setDeleting(null); void readPools(); void readAccounts(); } }}>
      <p>{tr("Remove this pool definition and its managed routing combos? This does not delete the account.")}</p>
      <div className="row-actions"><button type="button" className="btn-ghost" disabled={busy} onClick={() => { setDeleting(null); void readPools(); void readAccounts(); }}>{tr("Cancel")}</button><button type="button" className="btn-danger" disabled={busy} onClick={() => void removePool()}>{tr("Delete pool")}</button></div>
    </Modal>
  </div>;
}



export function quotaPage(rows: QuotaRow[], search: string, requestedPage: number, pageSize = 8) {
  const query = search.trim().toLowerCase();
  const filtered = rows.filter(r => !query || `${r.name} ${r.plan ?? ""}`.toLowerCase().includes(query));
  const { page, pages, total, pageSize: size } = paginationState(filtered.length, pageSize, requestedPage);
  return { rows: filtered.slice((page - 1) * size, page * size), total, pages, page };
}

export function QuotaBrowser({ lookup, rows, names, now = Date.now(), live, syncingAll, onRefresh, onCheckGroup, selectedProvider, onSelectProvider, onOpenResetCredits }: {
  rows: QuotaRow[]; names: Map<string, string>; now?: number; live: Record<string, Live>; syncingAll: boolean;
  onRefresh: (id: string) => void; onCheckGroup: (rows: QuotaRow[]) => void;
  lookup?: ReturnType<typeof modelLookup>;
  selectedProvider?: string; onSelectProvider?: (provider: string) => void;
  onOpenResetCredits?: (row: QuotaRow) => void;
}) {
  const tr = useQuotaTranslator();
  const [localSelected, setLocalSelected] = useState(rows[0]?.provider ?? "");
  const selected = selectedProvider === undefined ? localSelected : selectedProvider;
  const setSelected = onSelectProvider ?? setLocalSelected;
  const [search, setSearch] = useState("");
  const [providerSearch, setProviderSearch] = useState("");
  const [showProviders, setShowProviders] = useState(true);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(8);
  const providers = [...new Set(rows.map(r => r.provider))];
  const current = providers.includes(selected) ? selected : providers[0];
  const pool = rows.filter(r => r.provider === current);
  const result = quotaPage(pool, search, page, pageSize);
  // Keep controlled state in sync when cached data removes pages or providers.
  if (page !== result.page) setPage(result.page);
  const busy = syncingAll || Object.values(live).some(l => l.busy);
  return <>
    <section className="quota-selector" aria-label={tr("Provider categories")}>
      <div className="toolbar quota-selector-toolbar">
        <input aria-label={tr("Search providers")} type="search" placeholder={tr("Search providers")} value={providerSearch} onChange={e => setProviderSearch(e.target.value)} />
        <button type="button" className="btn-ghost" aria-expanded={showProviders} aria-controls="quota-provider-list" onClick={() => setShowProviders(v => !v)}>{showProviders ? tr("Hide providers") : tr("Show providers")}</button>
      </div>
      {showProviders && <div id="quota-provider-list" className="quota-provider-grid">
        {providers.filter(provider => `${provider} ${providerLabel(provider, names)}`.toLowerCase().includes(providerSearch.trim().toLowerCase())).map(provider => {
          const count = rows.filter(r => r.provider === provider).length;
          const label = providerLabel(provider, names);
          return <button type="button" key={provider} className="btn-ghost quota-provider" aria-pressed={provider === current} onClick={() => { setSelected(provider); setPage(1); }}>
            <ProviderIcon providerId={provider} label={label} size={32} />
            <span className="quota-provider-label"><strong>{label}</strong><small>{count} {tr(count === 1 ? "account" : "accounts")}</small></span>
            {provider === current && <span className="quota-selected">{tr("Selected")}</span>}
          </button>;
        })}
      </div>}
      {showProviders && providers.length > 0 && !providers.some(provider => `${provider} ${providerLabel(provider, names)}`.toLowerCase().includes(providerSearch.trim().toLowerCase())) && <p className="muted">{tr("No matching providers.")}</p>}
    </section>
    <div className="toolbar">
      <input aria-label={tr("Search accounts")} type="search" placeholder={tr("Search accounts")} value={search} onChange={e => { setSearch(e.target.value); setPage(1); }} />
      <span className="muted">{result.total} {tr(result.total === 1 ? "account" : "accounts")}</span>
      <button className="btn-ghost" disabled={busy || !pool.some(r => r.quotaSupported !== false && r.isActive !== false)} onClick={() => onCheckGroup(pool)}>{tr("Refresh provider")}</button>
    </div>
    <div className="quota-account-grid">
      {result.rows.map(row => {
        const status = live[row.connectionId];
        const response = asRecord(status?.data);
        const renderModels = (ids: string[]) => ids.map((id, i) => {
          const name = lookup?.(id, row.provider);
          return <span key={i}>{i > 0 && ", "}{name ? <ModelName id={id} name={name} /> : id}</span>;
        });
        const rawLive = status?.data !== undefined ? toWindows(row.provider, status.data) : [];
        const fresh: QuotaWindow[] = rawLive.map(w => ({ ...w, fetchedAt: response?._stale === true ? null : status?.checkedAt ?? null, stale: response?._stale === true }));
        const baseline = mergeWindows(status?.previousWindows ?? [], row.windows ?? []);
        const cachedNewer = status?.snapshotAt !== undefined
          ? !!row.fetchedAt && row.fetchedAt !== status.snapshotAt
          : !!(status?.checkedAt && row.fetchedAt && Date.parse(row.fetchedAt) > Date.parse(status.checkedAt));
        // Stale responses may contain a merged cache with mixed timestamps; prefer
        // snapshot provenance and retain only response windows absent from it.
        const windows = cachedNewer ? baseline : response?._stale === true ? mergeWindows(fresh, baseline) : mergeWindows(baseline, fresh);
        const unreported = [...new Set(row.unreportedQuotaModels ?? [])].filter(id => !windows.some(w => w.models?.includes(id)));
        const stale = (!cachedNewer && response?._stale === true) || !!status?.error;
        const warning = status?.error ?? (typeof response?._staleReason === "string" ? response._staleReason : null) ?? (typeof response?.message === "string" ? response.message : null) ?? row.message;
        const plan = !cachedNewer && typeof response?.plan === "string" ? response.plan : row.plan;
        const resetObservation = !cachedNewer && response ? response.bankedResetCredits : row.bankedResetCredits;
        const bankedResetCredits = typeof resetObservation === "number" && Number.isSafeInteger(resetObservation) && resetObservation >= 0 ? resetObservation : null;
        const fetched = stale ? (typeof response?._staleSince === "string" ? response._staleSince : row.fetchedAt) : (!cachedNewer && fresh.length && status?.checkedAt ? status.checkedAt : row.fetchedAt);
        const renderWindow = (w: QuotaWindow) => {
          const reset = quotaResetLabel(w.resetAt, now);
          const invalidPercent = w.percentRemaining != null && (!Number.isFinite(w.percentRemaining) || w.percentRemaining < 0 || w.percentRemaining > 100);
          const isFresh = !stale && !cachedNewer && w.stale !== true && fresh.includes(w);
          return <section className="quota-window" key={w.key}>
            <div className="quota-window-head"><strong>{tr(w.label)}</strong><span>{w.unlimited ? tr("Unlimited") : w.percentRemaining != null ? tr("{0} left", {0: fmtPct(w.percentRemaining)}) : tr("Remaining unknown")}</span></div>
            {invalidPercent && <p className="bad">{tr("Invalid upstream percentage; meter is display-clamped.")}</p>}
            {w.percentRemaining != null && Number.isFinite(w.percentRemaining) && !w.unlimited && <Meter value={w.percentRemaining} />}
            <div className="quota-window-head"><span>{w.used != null && w.total != null ? tr("{0} used", {0: fmtUsedLimit(w)}) : fmtUsedLimit(w)}</span><span>{tr("Reset")}: {reset.kind === "unknown" ? tr(reset.label) : reset.label}</span></div>
            <small className="muted">{stale || w.stale || (!cachedNewer && fresh.length > 0 && !isFresh) ? tr("Stale") : isFresh ? tr("Fresh") : tr("Cached")} · {w.fetchedAt ? `${tr("Updated")}: ${when(w.fetchedAt)}` : tr("Time unknown")}</small>
            {reset.kind === "past" && <small className="muted">{tr("Reset time elapsed; check provider to verify allowance.")}</small>}
            {!!w.models?.length && <details><summary>{tr("Models (")}{w.models.length})</summary>{renderModels(w.models)}</details>}
          </section>;
        };
        return <article className="quota-account" key={row.connectionId}>
          <header><div><h3>{row.name}</h3><span className="vendor-badge">{plan ?? tr("Plan unknown")}</span></div><button type="button" className="btn-ghost" disabled={busy || row.isActive === false || row.quotaSupported === false} onClick={() => onRefresh(row.connectionId)}>{status?.busy ? tr("Checking…") : tr("Check now")}</button></header>
          <div className={row.isActive === false ? "muted" : tokenTone(row.tokenStatus)}>{row.isActive === false && <>{tr("Disabled ·")} </>}{tr("Token")}: {tr(row.tokenStatus)}</div>
          {row.provider === "codex" && (bankedResetCredits != null || onOpenResetCredits) && (
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
              <span>
                {tr("Banked reset credits")}: <strong>{bankedResetCredits != null ? bankedResetCredits : tr("Unknown")}</strong>{bankedResetCredits != null && ` · ${tr(stale || (cachedNewer || !response) && row.bankedResetCreditsStale ? "Stale" : "Cached")}`}
              </span>
              {onOpenResetCredits && row.isActive !== false && (
                <button
                  type="button"
                  className="btn-ghost"
                  style={{ padding: "2px 8px" }}
                  disabled={busy}
                  onClick={() => onOpenResetCredits(row)}
                >
                  {tr("Reset credits")}
                </button>
              )}
            </div>
          )}
          {row.provider === "codebuddy-cn" && <>
            <div>{tr("Credit")}: {tr(row.creditStatus === "observed" ? (stale ? "Stale" : "Observed") : row.creditStatus === "stale" ? "Stale" : "Unknown")}</div>
            {row.accountCooldownUntil && <div>{tr("Account cooldown")}: {when(row.accountCooldownUntil)}</div>}
            {!!row.modelCooldowns?.length && <details className="quota-more quota-cooldowns"><summary>{tr("Model cooldowns (this process only)")} ({row.modelCooldowns.length})</summary>{row.modelCooldowns.map((lock, i) => <div key={`${lock.model}:${i}`}>{renderModels([lock.model])} · {lock.reason} · {when(lock.until)}</div>)}</details>}
          </>}
          <p className="quota-fetched muted">{stale ? tr("Stale") : fresh.length && !cachedNewer ? tr("Freshly checked") : tr("Cached")} · {fetched ? `${tr("Updated")}: ${when(fetched)}` : tr("Never synced")}</p>
          {warning && <p className="bad" role="status">{warning}</p>}
          {!!unreported.length && <>
            <p className="muted">{tr("Quota not provided")}: {renderModels(unreported.slice(0, 4))} · {tr("Catalog only; not proof of availability")}</p>
            {unreported.length > 4 && <details className="quota-more"><summary>{tr("Quota not provided")} ({unreported.length - 4})</summary><p className="muted">{renderModels(unreported.slice(4))}</p></details>}
          </>}
          {row.quotaSupported === false ? <p className="muted">{tr("Upstream quota API unavailable")}</p> : windows.length === 0 ? <p className="muted">{row.fetchedAt ? tr("Quota unavailable") : tr("Not synced yet")}</p> : <>
            {windows.slice(0, 3).map(renderWindow)}
            {windows.length > 3 && <details className="quota-more"><summary>{tr("More quota windows")} ({windows.length - 3})</summary>{windows.slice(3).map(renderWindow)}</details>}
          </>}
        </article>;
      })}
    </div>
    {!result.total && <p className="muted">{tr("No matching accounts.")}</p>}
    <Pagination total={result.total} page={result.page} pageSize={pageSize} onPageChange={setPage} onPageSizeChange={setPageSize} itemLabel="accounts" />
  </>;
}

const asRecord = (value: unknown): Record<string, unknown> | null => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;

/** New observations replace only matching windows/models; retain unreported cached data. */
export function mergeWindows(cached: QuotaWindow[], fresh: QuotaWindow[]): QuotaWindow[] {
  const freshModels = new Set(fresh.flatMap(w => w.models ?? []));
  const freshKeys = new Set(fresh.map(w => w.key));
  const retained = cached.flatMap(w => {
    if (freshKeys.has(w.key) && !w.models?.length) return [];
    if (!w.models?.length) return [w];
    const models = w.models.filter(m => !freshModels.has(m));
    return models.length ? [{ ...w, key: freshKeys.has(w.key) ? `${w.key}:cached` : w.key, models }] : [];
  });
  return [...fresh, ...retained];
}

function toWindows(provider: string, data: unknown): QuotaWindow[] {
  const q = (data as { quotas?: unknown } | null)?.quotas;
  const entries: [string, unknown][] = Array.isArray(q)
    ? q.map((v, i) => [String((v as { name?: string })?.name ?? `window ${i + 1}`), v])
    : q && typeof q === "object"
      ? Object.entries(q)
      : [];
  const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  const out: QuotaWindow[] = [];

  for (const [rawKey, v] of entries) {
    if (!v || typeof v !== "object") continue;
    const o = v as Record<string, unknown>;
    const unknownFraction = (provider === "antigravity" || provider === "agy") && o.fractionReported === false;
    const used = unknownFraction ? null : n(o.used);
    const total = unknownFraction ? null : n(o.total);
    const remaining = unknownFraction ? null : n(o.remaining);
    let pct = unknownFraction ? null : n(o.remainingPercentage);
    if (total != null && total > 0) {
      const exactRem = remaining != null ? Math.max(0, Math.min(total, remaining)) : used != null ? Math.max(0, total - used) : null;
      if (exactRem != null && (pct === null || (pct === 0 && exactRem > 0))) {
        pct = (exactRem / total) * 100;
      }
    }
    const resetAt = typeof o.resetAt === "string" && o.resetAt ? o.resetAt : null;
    const unlimited = o.unlimited === true;

    if (provider === "antigravity" || provider === "agy") {
      const k = rawKey.toLowerCase();
      const fam = k.startsWith("gemini-4-argon")
        ? { id: "argon", label: "Gemini 4 Argon" }
        : k.startsWith("claude-") || k.startsWith("gpt-oss")
          ? { id: "claude", label: "Claude / GPT-OSS" }
          : k.startsWith("gemini-3")
            ? { id: "flash", label: "Gemini 3 Flash" }
            : { id: rawKey, label: rawKey };
      const groupKey = `${fam.id}:${total ?? -1}:${used ?? -1}:${remaining ?? -1}:${pct ?? -1}:${resetAt ?? ""}:${unlimited}`;
      const existing = out.find((w) => w.key === groupKey);
      if (existing) {
        existing.models = [...(existing.models ?? []), rawKey];
        continue;
      }
      out.push({ key: groupKey, label: fam.label, models: [rawKey], used, total, remaining, percentRemaining: pct, resetAt, unlimited });
    } else {
      const label =
        rawKey === "session"
          ? "5h Session"
          : rawKey === "weekly"
            ? "Weekly"
            : typeof o.displayName === "string" && o.displayName.trim()
              ? o.displayName.trim()
              : rawKey;
      out.push({ key: rawKey, label, models: [rawKey], used, total, remaining, percentRemaining: pct, resetAt, unlimited });
    }
  }
  return out;
}

const tokenTone = (s: string) => (s === "valid" ? "ok" : s === "refreshable" || s === "expiring" || s === "refreshing" ? "muted" : "bad");
