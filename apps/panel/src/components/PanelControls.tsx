import type { ReactNode, ComponentPropsWithoutRef } from "react";
import { RefreshCw } from "lucide-react";
import { useTranslator } from "../lib/useTranslator.ts";

export function ReloadButton({ label, onClick, disabled, title }: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  title?: string;
}) {
  return <button type="button" className="btn-ghost reload-button" disabled={disabled} onClick={onClick} title={title}>
    <RefreshCw size={14} aria-hidden="true" />
    <span>{label}</span>
  </button>;
}

export function SectionHeading({ title, description, actions }: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
}) {
  return <div className="section-head section-heading">
    <div>
      <h2>{title}</h2>
      {description && <p className="muted">{description}</p>}
    </div>
    {actions && <div className="row-actions">{actions}</div>}
  </div>;
}

/** Keep the native menu, arrow keys and option values, including opaque server identifiers. */
export function FilterSelect({ label, allLabel, allValue = "all", count, children, ...props }:
  Omit<ComponentPropsWithoutRef<"select">, "className" | "aria-label"> & {
    label: string; allLabel?: string; allValue?: string; count?: number;
  }) {
  return <select {...props} aria-label={label} className="filter-select">
    {allLabel && <option value={allValue}>{count == null ? allLabel : `${allLabel} (${count})`}</option>}
    {children}
  </select>;
}

/** Keep a selected value visible even when a bounded feed evicts its last matching row. */
export function CountedFilter({ label, allLabel, values, value, onChange }: {
  label: string; allLabel: string; values: string[]; value: string; onChange: (value: string) => void;
}) {
  const counts = new Map<string, number>();
  for (const key of values) if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
  if (value !== "all" && !counts.has(value)) counts.set(value, 0);
  return <FilterSelect label={label} allLabel={allLabel} count={values.length} value={value}
    onChange={event => onChange(event.target.value)}>
    {[...counts.keys()].sort().map(key => <option key={key} value={key}>{key} ({counts.get(key)})</option>)}
  </FilterSelect>;
}

export function MoveButtons({ index, count, onMove, disabled, step = false }: {
  index: number; count: number; onMove: (delta: -1 | 1) => void; disabled?: boolean; step?: boolean;
}) {
  const tr = useTranslator();
  return <>
    <button type="button" className="btn-ghost" disabled={disabled || index <= 0} onClick={() => onMove(-1)} aria-label={tr(step ? "Move step up" : "Move up")}>↑</button>
    <button type="button" className="btn-ghost" disabled={disabled || index < 0 || index >= count - 1} onClick={() => onMove(1)} aria-label={tr(step ? "Move step down" : "Move down")}>↓</button>
  </>;
}
