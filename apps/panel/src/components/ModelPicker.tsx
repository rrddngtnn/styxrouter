import { Popover } from "@radix-ui/themes";
import { ChevronDown } from "lucide-react";
import { useId, useMemo, useRef, useState, type KeyboardEventHandler } from "react";
import { useFetch } from "../lib/useFetch.ts";
import { useTranslator } from "../lib/useTranslator.ts";
import { ModelName } from "./ModelName.tsx";
import "./panel-menu.css";
import "./catalog-controls.css";

export interface CatalogOption { id: string; name?: string; owned_by?: string; type?: string; supported_endpoints?: string[]; capabilities?: { fixed_effort?: string } }

/** Match loosely, but keep the first exact ID and catalog order within each effort group. */
export function modelSuggestions(catalog: readonly CatalogOption[], query: string, includeNoThink = false): CatalogOption[] {
  const term = query.trim().toLowerCase();
  const seen = new Set<string>();
  const regular: CatalogOption[] = [];
  const fixed: CatalogOption[] = [];
  for (const model of catalog) {
    if (!model.id || (!includeNoThink && model.id.startsWith("no-think/")) || seen.has(model.id)) continue;
    seen.add(model.id);
    if (term && !model.id.toLowerCase().includes(term) && !model.name?.toLowerCase().includes(term)) continue;
    (model.capabilities?.fixed_effort ? fixed : regular).push(model);
  }
  return regular.concat(fixed);
}

export function ModelPicker({ label, value, onChange, onKeyDown, catalog, disabled = false, includeNoThink = false, placeholder = "provider/model-id" }: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  onKeyDown?: KeyboardEventHandler<HTMLInputElement>;
  catalog?: CatalogOption[];
  disabled?: boolean;
  includeNoThink?: boolean;
  placeholder?: string;
}) {
  const tr = useTranslator();
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const composing = useRef(false);
  // Opening the list doesn't select a match: Enter still belongs to the caller while typing.
  const [menu, setMenu] = useState<{ activeId?: string } | null>(null);
  const state = useFetch<{ data?: CatalogOption[] }>(catalog ? null : "/v1/models?configuredOnly=true&prefix=canonical");
  const options = catalog ?? (state.status === "ok" ? state.data.data ?? [] : []);
  const matches = useMemo(() => modelSuggestions(options, value, includeNoThink), [options, value, includeNoThink]);
  const open = !disabled && menu !== null && matches.length > 0;
  const activeId = open ? menu?.activeId : undefined;
  const active = activeId ? matches.findIndex(model => model.id === activeId) : -1;
  const hint = !catalog && state.status === "loading" ? tr("Loading catalog. Manual model IDs are available.")
    : !catalog && state.stale ? tr("Model catalog: Cached data — refresh failed. You can still enter a model ID manually.")
    : !catalog && state.status === "error" ? tr("Catalog unavailable. Enter a model ID manually.")
    : options.length === 0 ? tr("No configured models. Enter a model ID manually.")
    : tr("Choose a catalog model or enter an ID manually.");

  function choose(model: CatalogOption) {
    setMenu(null);
    if (model.id !== value) onChange(model.id);
  }

  function isComposing(event: KeyboardEvent) {
    return composing.current || event.isComposing || event.keyCode === 229;
  }

  const handleKeyDown: KeyboardEventHandler<HTMLInputElement> = event => {
    if (isComposing(event.nativeEvent)) return;
    if (matches.length && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      event.preventDefault();
      const next = event.key === "ArrowDown" ? (active + 1) % matches.length
        : active <= 0 ? matches.length - 1 : active - 1;
      setMenu({ activeId: matches[next].id });
      // The first arrow press can also mount and position the portalled list.
      requestAnimationFrame(() => list.current?.children[next]?.scrollIntoView({ block: "nearest" }));
      return;
    }
    if (event.key === "Enter" && active >= 0) {
      event.preventDefault();
      choose(matches[active]);
      return;
    }
    if (event.key === "Tab" || event.key === "Enter") setMenu(null);
    onKeyDown?.(event);
  };

  return <div className="panel-model-picker">
    <label id={`${id}-label`} htmlFor={id}>{tr(label)}</label>
    <Popover.Root open={open} onOpenChange={next => setMenu(next ? {} : null)}>
      <div className="model-picker-field">
        <Popover.Anchor virtualRef={input} />
        <input ref={input} id={id} type="text" role="combobox" aria-autocomplete="list" aria-expanded={open}
          aria-controls={open ? `${id}-options` : undefined} aria-describedby={`${id}-hint`}
          aria-activedescendant={active >= 0 ? `${id}-option-${active}` : undefined}
          placeholder={placeholder} autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false}
          value={value} disabled={disabled}
          onCompositionStart={() => { composing.current = true; }}
          onCompositionEnd={() => { composing.current = false; }}
          onClick={() => setMenu({})} onBlur={() => { composing.current = false; setMenu(null); }}
          onKeyDown={handleKeyDown}
          onChange={event => {
            onChange(event.currentTarget.value);
            setMenu({});
            if (list.current) list.current.scrollTop = 0;
          }} />
        {!disabled && matches.length > 0 && <ChevronDown aria-hidden="true" size={16} />}
      </div>
      {open && <Popover.Content ref={list} id={`${id}-options`} role="listbox" aria-labelledby={`${id}-label`}
        className="panel-menu model-suggestions" sideOffset={4}
        onOpenAutoFocus={event => event.preventDefault()} onCloseAutoFocus={event => event.preventDefault()}
        onInteractOutside={event => { if (event.target === input.current) event.preventDefault(); }}
        onEscapeKeyDown={event => {
          // Radix handles Escape in the capture phase, before the input receives it.
          if (isComposing(event)) event.preventDefault();
          event.stopPropagation();
        }}
        onMouseDown={event => event.preventDefault()}>
        {matches.map((model, index) => <div key={model.id} id={`${id}-option-${index}`}
          className="panel-menu-option" role="option" aria-selected={index === active}
          onPointerMove={event => {
            if (event.pointerType === "mouse" && index !== active) setMenu({ activeId: model.id });
          }}
          onClick={() => choose(model)}>
          <ModelName id={model.id} name={model.name} />
        </div>)}
      </Popover.Content>}
    </Popover.Root>
    <small className="muted" id={`${id}-hint`} role="status">{hint}</small>
  </div>;
}
