import { useState, type ReactNode } from 'react';
import { compareModelNames, withoutProvider } from '../lib/model-names.ts';
import { toast } from 'sonner';
import { Modal } from '../lib/actions.tsx';
import { useFetch } from '../lib/useFetch.ts';
import {ReadFreshness} from './OperationalUI';
import { usePreferences } from '../lib/preferences.tsx';
import { diagnosticText, InferenceSummary, type InferenceResult as Result } from './InferenceSummary.tsx';

type Account = { id: string; provider: string; name: string | null; isActive: boolean };

export function AccountModelTest({ account, disabled, children }: { account: Account; disabled: boolean; children: (summary: ReactNode, trigger: ReactNode) => ReactNode }) {
 const {t,language,locale}=usePreferences();
 const [open,setOpen]=useState(false);
 const [result,setResult]=useState<Result | null>(null);
 const summary = result && <InferenceSummary result={result} language={language} locale={locale} provider={account.provider} onDetails={()=>setOpen(true)} />;
 const trigger = <button type="button" className="btn-ghost" disabled={disabled || !account.isActive} onClick={()=>setOpen(true)}>{t("Test Model")}</button>;
 return <>
  {children(summary, trigger)}
  <Modal maxWidth="min(520px, calc(100vw - 32px))" open={open} onOpenChange={setOpen} title={t("Test Model — {account}",{account:account.name ?? t("Account")})} description={t("Runs real inference on this exact account. No account or model fallback. This may incur usage charges; credential and catalog checks are separate.")}>
   {open && <AccountModelTestForm account={account} result={result} onResult={setResult} />}
  </Modal>
 </>;
}
function AccountModelTestForm({account,result,onResult}:{account:Account;result:Result|null;onResult:(result:Result)=>void}) {
 const {t,locale,language}=usePreferences();
 const models=useFetch<{prefix:string;catalogStatus?:string;models:{id:string;name?:string;displayName?:string;type?:string}[]}>(`/api/providers/${encodeURIComponent(account.provider)}/models?connectionId=${encodeURIComponent(account.id)}`);
 const [model,setModel]=useState('');
 const [busy,setBusy]=useState(false);
 const canonical = models.status === 'ok' && model ? `${models.data.prefix}/${model}` : '';
 async function run() {
  if (models.status !== 'ok' || models.stale || models.pending || !model || busy) return;
  setBusy(true);
  try {
   const response=await fetch('/api/model-test',{method:'POST',credentials:'same-origin',redirect:'error',headers:{'Content-Type':'application/json'},body:JSON.stringify({model:canonical,connectionId: account.id})});
   const data:Result=await response.json();
   const next={...data,model:data.model ?? canonical,httpStatus:data.httpStatus ?? response.status,status:data.status ?? (response.ok ? 'success' : 'failed'),observedAt:data.observedAt ?? new Date().toISOString()};
   onResult(next);
   if (next.ok) toast.success(t("Model inference succeeded")); else toast.error(t("Model inference did not succeed"));
  } catch {onResult({status:'failed',error:t("Request failed"),observedAt:new Date().toISOString()});toast.error(t("Model inference request failed"));}
  finally {setBusy(false);}
 }
 return <div className="stack-form" style={{minWidth:0,overflowWrap:'anywhere'}}>
  <ReadFreshness resource="Provider models" state={models}/><label>{t("Model")}<select style={{minWidth:0,maxWidth:'100%'}} aria-label={t("Model")} value={model} onChange={e=>setModel(e.target.value)} disabled={busy || models.status !== 'ok'}><option value="">{t("Choose a model")}</option>
   {models.status==='ok' && models.data.models.map(m=>({id:m.id,name:withoutProvider(m.displayName ?? m.name ?? m.id)}))
    .sort((a,b)=>compareModelNames(a.name,b.name))
    .map(m=><option key={m.id} value={m.id}>{m.name} · {m.id}</option>)}
  </select></label>
  {models.status==='ok' && <p>{models.data.catalogStatus === 'known' ? t("Account synced inventory; not proof of entitlement or inference.") : t("Inventory unknown \u2014 provider inventory only, not account entitlement.")}</p>}
  {canonical && <p>{t("Selected")}: <code>{canonical}</code></p>}
  {models.status==='error' && <p role="alert">{t("Model inventory unavailable.")}</p>}
  <button type="button" className="btn-add" disabled={busy || !model || models.stale || models.pending || models.status !== "ok"} onClick={()=>void run()}>{busy?t("Testing\u2026"):t("Run inference")}</button>
  {result && <div role="status"><p>{t("Inference")}: {t(result.status ?? 'unknown')}</p><p>{t("Model")}: {result.model}</p><p>{t('HTTP')}: {result.httpStatus ?? '—'}</p><p>{diagnosticText(result.error, language)}</p>{result.output && <pre style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{diagnosticText(result.output, language)}</pre>}<p>{t("Finish")}: {result.finishReason ?? '—'}</p><p>{t("Usage")}: {result.usage ? JSON.stringify(result.usage) : t('unknown')}</p><p>{t("Observed")}: {result.observedAt ? new Date(result.observedAt).toLocaleString(locale) : '—'}</p></div>}
 </div>;
}
