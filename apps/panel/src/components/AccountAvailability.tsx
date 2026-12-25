import { useRef, useState, type ReactNode } from "react";
import { Modal } from "../lib/actions.tsx";
import { api } from "../lib/api.ts";
import { usePreferences } from "../lib/preferences.tsx";
import { useFetch } from "../lib/useFetch.ts";
import { ReadFreshness } from "./OperationalUI.tsx";

const reasons = {
  disabled: "Account disabled", expired: "Token expired", cooldown: "Account or model cooldown",
  excluded: "Excluded by account model rule", notAdvertised: "Not advertised by this account",
  quota: "Quota exhausted or policy limit reached", unavailable: "Account unavailable",
};
type Observation = {
  advertisedCount: number | null; syncedAt: string | null; advertised: boolean | null;
  reason: keyof typeof reasons | null; modelDiscovery: string;
};
type Account = { id: string; provider: string; name: string | null; isActive: boolean; modelDiscoveryEligible?: boolean };

export function CatalogObservation({ data, selected }: { data: Observation; selected: boolean }) {
  const { t, locale } = usePreferences();
  return <div role="status">
    <div>{t("Last catalog refresh")}: {data.syncedAt ? <time dateTime={data.syncedAt}>{new Date(data.syncedAt).toLocaleString(locale)}</time> : t("unknown")}</div>
    <div>{t("Advertised models")}: {data.advertisedCount ?? t("unknown")}</div>
    {selected && <div>{t("Advertised by account catalog")}: {t(data.advertised == null ? "unknown" : data.advertised ? "Yes" : "No")}</div>}
    {data.reason && <strong>{t(reasons[data.reason])}</strong>}
  </div>;
}

export function canRefreshCatalog(account: Account, capability: string) {
  return account.isActive && account.modelDiscoveryEligible === true && /^[A-Za-z0-9-]{1,100}$/.test(account.id)
    && (capability === "supported" || capability === "may-refresh-credentials");
}

export function AccountAvailability({ account, disabled, onUpdated, renderTrigger }: {
  account: Account;
  disabled: boolean;
  onUpdated: () => void;
  renderTrigger?: (open: () => void) => ReactNode;
}) {
  const { t } = usePreferences();
  const [open, setOpen] = useState(false);
  const [model, setModel] = useState("");
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const [notice, setNotice] = useState("");
  const path = `/api/providers/${encodeURIComponent(account.provider)}/model-availability?connectionId=${encodeURIComponent(account.id)}`;
  const catalog = useFetch<Observation & { modelIds: string[] }>(open ? path : null);
  const check = useFetch<Observation>(open && model ? `${path}&model=${encodeURIComponent(model)}` : null);
  const current = model ? check : catalog;
  const refreshable = catalog.data && canRefreshCatalog(account, catalog.data.modelDiscovery);
  const blocked = disabled || busy || catalog.pending || catalog.stale;
  async function sync() {
    if (blocked || !refreshable || lock.current) return;
    lock.current = true;
    setBusy(true); setNotice("");
    try {
      const result = await api.post<{ success: boolean; syncedModels: number }>(`/api/providers/${encodeURIComponent(account.id)}/sync-models`);
      if (result?.success === true && Number.isSafeInteger(result.syncedModels)) {
        setNotice("Account catalog updated.");
        setModel(""); catalog.reload(); onUpdated();
      } else setNotice("Could not confirm the catalog update.");
    } catch { setNotice("Catalog update was not completed."); }
    finally { lock.current = false; setBusy(false); }
  }
  const openDialog = () => { setNotice(""); setModel(""); setOpen(true); };
  return <>
    {renderTrigger
      ? renderTrigger(openDialog)
      : <button type="button" className="btn-ghost" disabled={disabled} onClick={openDialog}>{t("Model availability")}</button>}
    <Modal open={open} onOpenChange={value => { if (!lock.current) setOpen(value); }} title={t("Model availability")} description={account.name || account.id}>
      <div className="stack-form account-availability">
        <ReadFreshness state={catalog} />
        {catalog.data && <>
          <p className="muted">{t("Provider models and cached account checks do not verify access or inference.")}</p>
          <label>{t("Model")}<select value={model} disabled={busy} onChange={e => setModel(e.target.value)}>
            <option value="">{t("Choose a model")}</option>
            {catalog.data.modelIds.map(id => <option key={id} value={id}>{id}</option>)}
          </select></label>
          {model && <ReadFreshness state={check} />}
          {current.data && <CatalogObservation data={current.data} selected={!!model} />}
          {refreshable && catalog.data.modelDiscovery === "may-refresh-credentials" && <p>{t("Fetching may refresh and save this account’s credentials.")}</p>}
          {refreshable && <button type="button" className="btn-add" disabled={blocked} onClick={() => void sync()}>{t(busy ? "Fetching models…" : "Refresh catalog")}</button>}
        </>}
        {notice && <p role="status">{t(notice)}</p>}
        <button type="button" className="btn-ghost" disabled={busy || current.pending} onClick={() => { setModel(""); catalog.reload(); }}>{t("Reload")}</button>
      </div>
    </Modal>
  </>;
}
