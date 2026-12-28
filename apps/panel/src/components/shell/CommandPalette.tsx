import { useEffect, useId, useRef, useState } from "react";
import { Dialog, VisuallyHidden } from "@radix-ui/themes";
import { ArrowRight, Search, X, type LucideIcon } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { useFetch } from "../../lib/useFetch.ts";
import { useTranslator } from "../../lib/useTranslator.ts";
import { ProviderIcon } from "../ProviderIcon.tsx";
import { navigation } from "./navigation.ts";
import "./command-palette.css";

interface Provider { id: string; name?: string; accounts?: number }
type Result = { label: string; detail: string; to: string; summary: string } & (
  { icon: LucideIcon; provider?: never } | { provider: Provider; icon?: never }
);

function ResultIcon({ item, large = false }: { item: Result; large?: boolean }) {
  if (item.provider) return <ProviderIcon providerId={item.provider.id} label={item.label} size={large ? 42 : 26} />;
  const Icon = item.icon;
  return <span className={large ? "shell-palette-icon" : undefined} aria-hidden="true"><Icon size={large ? 23 : 18} /></span>;
}

export function CommandPalette() {
  const t = useTranslator();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  const providers = useFetch<{ providers?: Provider[] }>(open ? "/api/providers" : null);
  const input = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDivElement>(null);
  const id = useId();
  const navigate = useNavigate();

  function changeOpen(next: boolean) {
    setQuery("");
    setSelected(0);
    setOpen(next);
  }
  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "k" || event.repeat ||
          event.isComposing || event.keyCode === 229 || event.defaultPrevented) return;
      if (!open && document.querySelector('[role="dialog"], [role="menu"], [role="listbox"]')) return;
      event.preventDefault();
      changeOpen(!open);
    }
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const viewport = window.visualViewport;
    const resize = () => dialog.current?.style.setProperty("--palette-viewport-height", `${viewport?.height ?? window.innerHeight}px`);
    resize();
    viewport?.addEventListener("resize", resize);
    window.addEventListener("resize", resize);
    return () => {
      viewport?.removeEventListener("resize", resize);
      window.removeEventListener("resize", resize);
    };
  }, [open]);

  const term = query.trim().toLowerCase();
  const results: Result[] = [
    ...navigation.map(item => ({ ...item, label: t(item.label), detail: t(item.group), summary: t(item.summary) })),
    ...(providers.data?.providers ?? []).map(provider => ({
      provider, label: provider.name || provider.id, detail: provider.id,
      summary: t("Manage accounts and models for this provider."), to: `/providers/${encodeURIComponent(provider.id)}`,
    })),
  ].filter(item => `${item.label} ${item.detail} ${item.to}`.toLowerCase().includes(term));
  const active = Math.min(selected, Math.max(0, results.length - 1));
  const current = results[active];
  const activeId = current ? `${id}-${active}` : undefined;
  useEffect(() => {
    if (open && activeId) document.getElementById(activeId)?.scrollIntoView({ block: "nearest" });
  }, [open, activeId, query]);
  function choose(item?: Result) {
    if (!item) return;
    changeOpen(false);
    navigate(item.to);
  }
  const pending = providers.status === "loading" || providers.pending;
  const failed = providers.status === "error" && !pending;

  return <Dialog.Root open={open} onOpenChange={changeOpen}>
    <Dialog.Trigger><button ref={trigger} type="button" className="btn-ghost shell-search-trigger"
      aria-label={t("Search pages and providers")} aria-keyshortcuts="Control+k Meta+k" title={t("Command Palette")}>
      <Search size={16} aria-hidden="true" /><span>{t("Search")}</span><kbd>Ctrl K</kbd>
    </button></Dialog.Trigger>
    <Dialog.Content ref={dialog} className="shell-palette" maxWidth="820px"
      onOpenAutoFocus={event => { event.preventDefault(); input.current?.focus(); }}
      onCloseAutoFocus={event => { event.preventDefault(); trigger.current?.focus(); }}>
      <VisuallyHidden asChild><div><Dialog.Title>{t("Go to")}</Dialog.Title>
        <Dialog.Description>{t("Find a page or provider. Use ↑ ↓ to select and Enter to open.")}</Dialog.Description>
      </div></VisuallyHidden>
      <div className="shell-palette-search">
        <Search size={19} aria-hidden="true" />
        <input ref={input} className="shell-palette-input" role="combobox" aria-label={t("Search pages and providers")}
          autoComplete="off" aria-autocomplete="list" aria-expanded="true" aria-controls={`${id}-results`}
          aria-activedescendant={activeId} value={query} placeholder={t("Search pages and providers…")}
          onChange={event => { setQuery(event.target.value); setSelected(0); }} onKeyDown={event => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              if (results.length) setSelected((active + (event.key === "ArrowDown" ? 1 : -1) + results.length) % results.length);
            } else if (event.key === "Enter") { event.preventDefault(); choose(current); }
          }} />
        <Dialog.Close><button type="button" className="btn-ghost shell-icon-button" aria-label={t("Close search")}><X size={18} /></button></Dialog.Close>
      </div>
      <div className="shell-palette-body">
        <div className="shell-palette-results" id={`${id}-results`} role="listbox" aria-label={t("Pages and providers")}>
          {results.map((item, index) => <div key={item.to} id={`${id}-${index}`} role="option" aria-selected={index === active}
            className="shell-palette-option" onPointerMove={event => { if (event.pointerType !== "touch") setSelected(index); }}
            onMouseDown={event => event.preventDefault()} onClick={() => choose(item)}>
            <ResultIcon item={item} /><span>{item.label}</span><small>{item.detail}</small>
          </div>)}
          {!current && <div className="shell-palette-empty" role="presentation">{pending ? t("Loading providers…") : t("No matching pages or providers.")}</div>}
        </div>
        {current && <aside className="shell-palette-preview" aria-label={t("Preview")}>
          <small>{t("Preview")} · {current.provider ? t("Provider") : current.detail}</small>
          <ResultIcon item={current} large />
          <strong>{current.label}</strong>
          <p>{current.summary}</p>
          {current.provider?.accounts != null && <p>{t("Connected accounts")}: {current.provider.accounts}</p>}
          <code>/panel{current.to}</code>
          <button type="button" className="btn-add" onClick={() => choose(current)}>{t("Open")} <ArrowRight size={15} aria-hidden="true" /></button>
        </aside>}
      </div>
      <footer className="shell-palette-footer">
        <div className="shell-palette-status" role="status">
          {pending ? t("Loading providers…") : failed ? t("Provider lookup unavailable. Pages are still available.") : t("{0} results", { 0: results.length })}
          {failed && <button type="button" className="btn-ghost" onClick={() => { input.current?.focus(); providers.reload(); }}>{t("Retry")}</button>}
        </div>
        {!failed && <div className="shell-palette-hints" aria-hidden="true"><kbd>↑ ↓</kbd>{t("Navigate")}<kbd>Enter</kbd>{t("Open")}<kbd>Esc</kbd>{t("Close")}</div>}
      </footer>
    </Dialog.Content>
  </Dialog.Root>;
}
