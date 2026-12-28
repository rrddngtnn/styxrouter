import { Popover } from "@radix-ui/themes";
import { Check, ChevronsUpDown, Search, type LucideIcon } from "lucide-react";
import { useId, useRef, useState } from "react";
import { useTranslator } from "../lib/useTranslator.ts";
import "./panel-menu.css";

type Choice<T extends string> = { id: T; name: string; icon?: LucideIcon; aliases?: string };

/** A searchable, closed set. Filtering never commits a choice or clears the current value. */
export function PanelSearchSelect<T extends string>({ choices, selected, label, searchLabel, onChange, className }: {
  choices: readonly Choice<T>[]; selected: Choice<T>; label: string; searchLabel: string;
  onChange: (id: T) => void; className?: string;
}) {
  const tr = useTranslator();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const id = useId();
  const words = query.trim().toLowerCase().split(/\s+/);
  const matches = choices.filter(item => {
    const text = `${item.name} ${item.id} ${item.aliases ?? ""}`.toLowerCase();
    return words.every(word => text.includes(word));
  });
  const index = Math.min(active, matches.length - 1);
  const Icon = selected.icon;
  function changeOpen(next: boolean) {
    setQuery("");
    setActive(Math.max(0, choices.findIndex(item => item.id === selected.id)));
    setOpen(next);
  }
  function choose(value: T) {
    setOpen(false);
    if (value !== selected.id) onChange(value);
  }
  function reveal(position: number) {
    list.current?.children[position]?.scrollIntoView({ block: "nearest" });
  }
  return <Popover.Root open={open} onOpenChange={changeOpen}>
    <Popover.Trigger>
      <button type="button" className={`panel-search-trigger ${className ?? ""}`} data-value={selected.id}
        aria-label={`${label}: ${selected.name}`} disabled={!choices.length}>
        {Icon && <Icon size={18} aria-hidden="true" />}<span>{selected.name}</span><ChevronsUpDown size={16} aria-hidden="true" />
      </button>
    </Popover.Trigger>
    {open && <Popover.Content className="panel-menu panel-search-select" aria-label={label} align="start" sideOffset={5}
      onOpenAutoFocus={event => { event.preventDefault(); input.current?.focus(); requestAnimationFrame(() => reveal(index)); }}>
      <div className="panel-search-field">
        <Search size={16} aria-hidden="true" />
        <input type="search" ref={input} autoComplete="off" aria-label={searchLabel} placeholder={searchLabel} role="combobox"
          aria-autocomplete="list" aria-expanded="true" aria-controls={id}
          aria-activedescendant={index < 0 ? undefined : `${id}-${index}`} value={query}
          onChange={event => { setQuery(event.target.value); setActive(0); if (list.current) list.current.scrollTop = 0; }}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing || event.keyCode === 229 || !matches.length) return;
            if (event.key === "Enter") { event.preventDefault(); choose(matches[index].id); return; }
            if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
            event.preventDefault();
            const next = (index + (event.key === "ArrowDown" ? 1 : -1) + matches.length) % matches.length;
            setActive(next); reveal(next);
          }} />
      </div>
      <div id={id} ref={list} role="listbox" aria-label={label}>
        {matches.map(({ id: value, name, icon: Mark }, i) => <div key={value} id={`${id}-${i}`} data-value={value}
          role="option" className="panel-menu-option" aria-selected={selected.id === value} data-active={i === index}
          onPointerMove={event => { if (event.pointerType === "mouse") setActive(i); }}
          onMouseDown={event => event.preventDefault()} onClick={() => choose(value)}>
          {Mark && <Mark size={16} aria-hidden="true" />}<span>{name}</span>
          {selected.id === value && <Check size={16} aria-hidden="true" />}
        </div>)}
      </div>
      {!matches.length && <div className="muted" role="status">{tr("No matches. Try another search.")}</div>}
    </Popover.Content>}
  </Popover.Root>;
}
