import { Check, Copy, Download, FileCode2, type LucideIcon } from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { useConfirmation } from "../ConfirmationDialog.tsx";
import { nextTabIndex } from "../../lib/tab-navigation.ts";
import { useTranslator } from "../../lib/useTranslator.ts";

export type Recipe = { title: string; file: string; body: string; tab?: string; download?: string };

export function WorkspaceTabs<T extends string>({ heading, label, items, value, onChange, children, className }: {
  label: string; items: readonly { id: T; label: string; icon?: LucideIcon }[];
  value: T; onChange: (id: T) => void; children: ReactNode; className: string; heading?: string;
}) {
  const id = useId();
  return <div className={className}>
    {heading && <h1>{heading}</h1>}
    <div role="tablist" aria-label={label} className="tools-tabs">
      {items.map(({ id: key, label: name, icon: Icon }, index) => <button key={key} type="button" role="tab"
        id={`${id}-${key}`} aria-controls={`${id}-panel`} aria-selected={value === key} tabIndex={value === key ? 0 : -1}
        className={value === key ? "tools-tab active" : "tools-tab"}
        onClick={() => { if (key !== value) onChange(key); }} onKeyDown={event => {
          const next = nextTabIndex(event.key, index, items.length);
          if (next === null) return;
          event.preventDefault();
          const item = items[next];
          if (item.id !== value) onChange(item.id);
          document.getElementById(`${id}-${item.id}`)?.focus();
        }}>
        {Icon && <Icon size={16} aria-hidden="true" />}{name}
      </button>)}
    </div>
    <div role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-${value}`}>{children}</div>
  </div>;
}

export function RecipeViewer({ recipes, withKey, index, onChange, children }: {
  recipes: Recipe[]; withKey?: Recipe[]; index: number; onChange: (index: string) => void; children?: ReactNode;
}) {
  const tr = useTranslator();
  const active = recipes[index] ? index : 0;
  const recipe = recipes[active];
  if (!recipe) return null;
  const secret = withKey?.[active]?.body;
  const preview = <>
    {children}
    <SnippetCard key={`${recipe.file}-${active}`} {...recipe} secretBody={secret !== recipe.body ? secret : undefined} />
  </>;
  if (recipes.length === 1) return preview;
  return <WorkspaceTabs className="tools-recipes" label={tr("Example")} value={String(active)} onChange={onChange}
    items={recipes.map((s, i) => ({ id: String(i), label: tr(s.tab ?? s.title) }))}>
    {preview}
  </WorkspaceTabs>;
}

export function SnippetCard({ title, file, body, secretBody, download }: Recipe & { secretBody?: string }) {
  const tr = useTranslator();
  const jsonFile = download?.endsWith(".json");
  const [status, setStatus] = useState<"copied" | "error" | null>(null);
  const confirmation = useConfirmation();
  const currentSecretBody = useRef(secretBody);
  currentSecretBody.current = secretBody;
  useEffect(() => { setStatus(null); }, [body, secretBody]);
  useEffect(() => {
    if (!status) return;
    const timer = window.setTimeout(() => setStatus(null), 2500);
    return () => window.clearTimeout(timer);
  }, [status]);
  async function copy(includeKey = false) {
    const snapshot = includeKey ? secretBody : body;
    if (!snapshot) return;
    if (includeKey) {
      const accepted = await confirmation.confirm({
        title: tr("Copy configuration with API key?"),
        description: tr("The clipboard will contain a client credential. Paste it only into a trusted destination."),
        resource: file, action: tr("Copy with key"), danger: true,
      });
      if (!accepted || currentSecretBody.current !== snapshot) return;
    }
    try {
      await navigator.clipboard.writeText(snapshot);
      if (includeKey) toast.success(tr("Copied"));
      else setStatus("copied");
    } catch { setStatus("error"); }
  }
  function save() {
    if (!download) return;
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([body], { type: jsonFile ? "application/json" : "text/plain;charset=utf-8" }));
    link.download = download;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }
  return <section className="tools-snippet-card" aria-label={tr(title)}>
    {confirmation.dialog}
    <header className="tools-snippet-head">
      <div className="tools-snippet-meta">{download && !jsonFile
        ? <>{tr("Run on Linux:")} <code>bash {download}</code></>
        : <><FileCode2 size={16} aria-hidden="true" /><code>{file}</code></>}</div>
      <div className="row-actions">
        <button type="button" className="btn-ghost" onClick={() => void copy()}>
          {status === "copied" ? <Check size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />}
          {status === "copied" ? tr("Copied") : tr("Copy snippet")}
        </button>
        {secretBody && <button type="button" className="btn-ghost" onClick={() => void copy(true)}>{tr("Copy with key")}</button>}
        {download && <button type="button" className="btn-add" onClick={save}><Download size={15} aria-hidden="true" />{tr(jsonFile ? "Download JSON" : "Download launcher")}</button>}
      </div>
    </header>
    {status === "error" && <div role="alert" className="bad tools-copy-status">{tr("Clipboard unavailable")}</div>}
    <pre tabIndex={0} aria-label={tr(title)} className="tools-snippet-body">{body}</pre>
  </section>;
}
