import type { ReactNode } from "react";
import { PanelSelect, type PanelSelectProps } from "./PanelSelect.tsx";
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

export function FilterSelect({ allLabel, allValue = "all", count, options, ...props }:
  Omit<PanelSelectProps, "className"> & {
    label: string; allLabel?: string; allValue?: string; count?: number;
  }) {
  const all = allLabel && { value: allValue, label: count == null ? allLabel : `${allLabel} (${count})` };
  return <PanelSelect {...props} className="filter-select" options={all ? [all, ...options] : options} />;
}

/** Keep a selected value visible even when a bounded feed evicts its last matching row. */
export function countedChoices(values: string[], value: string) {
  const counts = new Map<string, number>();
  for (const key of values) if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
  if (value !== "all" && !counts.has(value)) counts.set(value, 0);
  return [...counts.keys()].sort().map(key => ({ value: key, label: `${key} (${counts.get(key)})` }));
}

export function CountedFilter({ label, allLabel, values, value, onChange }: {
  label: string; allLabel: string; values: string[]; value: string; onChange: (value: string) => void;
}) {
  return <FilterSelect label={label} allLabel={allLabel} count={values.length} value={value}
    onValueChange={onChange} options={countedChoices(values, value)} />;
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
