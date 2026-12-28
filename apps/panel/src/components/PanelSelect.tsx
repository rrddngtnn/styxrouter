import { useEffect, useState, type ComponentProps } from "react";
import { DropdownMenu, Select } from "@radix-ui/themes";
import "./panel-menu.css";

/** Actions keep menu semantics; single-choice fields use a listbox on the same surface. */
export function PanelMenu({ className = "", ...props }: ComponentProps<typeof DropdownMenu.Content>) {
  return <DropdownMenu.Content align="end" collisionPadding={10} className={`panel-menu ${className}`} {...props} />;
}

export type PanelOption = string | { value: string | number; label: string; disabled?: boolean };
export interface PanelSelectProps {
  value: string | number;
  options: readonly PanelOption[];
  onValueChange: (value: string) => void;
  disabled?: boolean;
  label?: string;
  className?: string;
}

/** One controlled value. Deduplicate by ID, not by translated display name. */
export function panelChoices(options: readonly PanelOption[]) {
  const choices = new Map<string, { label: string; disabled?: boolean }>();
  for (const option of options) {
    const item = typeof option === "string" ? { value: option, label: option } : option;
    const id = String(item.value);
    if (!choices.has(id)) choices.set(id, item);
  }
  return choices;
}

// Radix reserves the empty string for a placeholder. Prefix every ID so an
// explicit empty choice (inherit / all / reset) cannot collide with a real ID.
const encode = (id: string) => `:${id}`;

export function PanelSelect({ value, options, onValueChange, disabled, label, className = "" }: PanelSelectProps) {
  const [open, setOpen] = useState(false);
  const choices = panelChoices(options);
  const current = String(value);
  const caption = choices.get(current)?.label ?? (current || "—");
  const locked = disabled || !choices.size;
  useEffect(() => { if (locked) setOpen(false); }, [locked]);
  return <Select.Root value={encode(current)} disabled={locked} open={open && !locked} onOpenChange={setOpen}
    onValueChange={token => {
      if (!token.startsWith(":")) return;
      const next = token.slice(1);
      const choice = choices.get(next);
      if (!locked && choice && !choice.disabled && next !== current) onValueChange(next);
    }}>
    <Select.Trigger className={`panel-select ${className}`} aria-label={label} data-value={current} title={caption}>
      {caption}
    </Select.Trigger>
    {open && !locked && <Select.Content position="popper" align="start" collisionPadding={10} className="panel-menu">
      {Array.from(choices, ([id, choice]) => <Select.Item key={id} value={encode(id)} data-value={id}
        textValue={choice.label} disabled={choice.disabled}>{choice.label}</Select.Item>)}
    </Select.Content>}
  </Select.Root>;
}
