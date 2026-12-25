import { DropdownMenu } from "@radix-ui/themes";
import { useState } from "react";
import { toast } from "sonner";
import { api, ApiError } from "../lib/api.ts";
import { Modal, useAction } from "../lib/actions.tsx";
import { useTranslator } from "../lib/useTranslator.ts";

type StrategyOverride = { fallbackStrategy?: string; stickyRoundRobinLimit?: number };
export interface OrderHealth {
  provider: string; total: number; healthy: boolean; changes: number; order: string; revision: string;
  preview: Array<{ id: string; from: number | null | "invalid"; to: number }>;
  issues: { nulls: number; zeros: number; invalid: number; duplicates: number; gaps: number };
}

export function OrderStatus({ health, disabled, repair, names }: {
  health: OrderHealth; disabled: boolean; repair: () => void; names: ReadonlyMap<string, string>;
}) {
  const tr = useTranslator();
  const { nulls, zeros, invalid, duplicates, gaps } = health.issues;
  return <div className="account-order-status">
    <div role="status">{health.healthy ? tr("Priorities are in order") : <>
      <strong>{tr("{0} of {1} priorities need repair", { 0: health.changes, 1: health.total })}</strong>
      <div className="muted">{tr("Unset: {0} · Zero: {1} · Invalid: {2} · Duplicate: {3} · Missing ranks: {4}",
        { 0: nulls, 1: zeros, 2: invalid, 3: duplicates, 4: gaps })}</div>
    </>}</div>
    {!health.healthy && <button type="button" className="btn-ghost" disabled={disabled} onClick={repair}>{tr("Repair priorities")}</button>}
    {health.preview.length > 0 && <details>
      <summary>{tr("Preview priority changes")}</summary>
      <ul>{health.preview.map(({ id, from, to }) => <li key={id}>
        <span>{names.get(id) || id.slice(0, 8)}</span>
        <span>{from === null ? tr("Unset") : from === "invalid" ? tr("Invalid priority") : `#${from}`} → #{to}</span>
      </li>)}</ul>
    </details>}
  </div>;
}
export interface AccountRouting {
  strategy: string;
  stickyLimit: number;
  overrides: Record<string, StrategyOverride>;
  revision: number;
  choices: string[];
}

export function StrategySelect({ choices, value, onChange, global, disabled }: {
  choices: string[]; value: string; onChange: (value: string) => void; global?: string; disabled?: boolean;
}) {
  const tr = useTranslator();
  return <label>{tr("Account fallback strategy")}
    <select value={value} onChange={event => onChange(event.target.value)} disabled={disabled}>
      {global && <option value="">{tr("Inherit global ({0})", { 0: global })}</option>}
      {choices.map(choice => <option key={choice} value={choice}>{choice}</option>)}
    </select>
  </label>;
}

/** The server owns the strategy list. Save only this provider, never a stale copy of the whole map. */
export function ProviderStrategy({ routing, provider, disabled, reload }: {
  routing: AccountRouting; provider: string; disabled: boolean; reload: () => void;
}) {
  const tr = useTranslator();
  const saved = Object.hasOwn(routing.overrides, provider) ? routing.overrides[provider] : undefined;
  const [strategy, setStrategy] = useState(saved?.fallbackStrategy ?? "");
  const [limit, setLimit] = useState(String(saved?.stickyRoundRobinLimit ?? ""));
  const { busy, error, run } = useAction(reload);
  const locked = disabled || busy !== null;
  const changed = strategy !== (saved?.fallbackStrategy ?? "") || limit !== String(saved?.stickyRoundRobinLimit ?? "");
  const effective = saved?.fallbackStrategy ?? routing.strategy;

  async function save() {
    if (locked || !changed) return;
    const override = strategy || limit ? {
      ...(strategy && { fallbackStrategy: strategy }),
      ...(limit && { stickyRoundRobinLimit: Number(limit) }),
    } : null;
    const result = await run("strategy", async () => {
      try {
        return await api.put<{ success: boolean }>(`/api/providers/${encodeURIComponent(provider)}/strategy`, {
          override, expectedRevision: routing.revision,
        });
      } catch (e) {
        if (e instanceof ApiError && e.status === 409) reload();
        throw e;
      }
    });
    if (result?.success) toast.success(tr("Account strategy saved"));
  }

  return <form className="stack-form account-strategy" onSubmit={event => { event.preventDefault(); void save(); }}>
    <div className="row-actions">
      <StrategySelect choices={routing.choices} value={strategy} global={routing.strategy} disabled={locked}
        onChange={value => { setStrategy(value); if (value !== "round-robin") setLimit(""); }} />
      {(strategy === "round-robin" || limit !== "") && <label>{tr("Sticky limit")}
        <input type="number" min={1} max={1000} step={1} disabled={locked} value={limit}
          placeholder={tr("Global: {0}", { 0: routing.stickyLimit })} onChange={event => setLimit(event.target.value)} />
      </label>}
      {changed && <button type="submit" className="btn-add" disabled={locked}>{tr("Save strategy")}</button>}
      {(strategy !== "" || limit !== "") && <button type="button" className="btn-ghost" disabled={locked}
        onClick={() => { setStrategy(""); setLimit(""); }}>{tr("Use global settings")}</button>}
    </div>
    <small className="muted">
      {tr("Active strategy")}: <code>{effective}</code> · {tr(saved ? "Provider override" : "Global")}
      {effective === "round-robin" && ` · ${tr("Sticky limit")}: ${saved?.stickyRoundRobinLimit ?? routing.stickyLimit}`}
      {" · "}{tr("Priority sets the order, not a permanent pin. Existing sessions may keep their account.")}
    </small>
    {error && <p className="bad" role="alert">{error}</p>}
  </form>;
}

type RankProps = { position: number; count: number; disabled: boolean; move: (position: number) => void };

export function PriorityMenu({ position, count, disabled, move, edit }: RankProps & { edit: () => void }) {
  const tr = useTranslator();
  if (count < 2) return null;
  return <>
    <DropdownMenu.Item disabled={disabled || position === 1} onSelect={() => move(1)}>{tr("Move to top")}</DropdownMenu.Item>
    <DropdownMenu.Item disabled={disabled || position === count} onSelect={() => move(count)}>{tr("Move to bottom")}</DropdownMenu.Item>
    <DropdownMenu.Item disabled={disabled} onSelect={edit}>{tr("Set priority…")}</DropdownMenu.Item>
    <DropdownMenu.Separator />
  </>;
}

export function PriorityDialog({ account, position, count, disabled, move, close }: RankProps & {
  account: string; close: () => void;
}) {
  const tr = useTranslator();
  const [draft, setDraft] = useState(String(position));
  const next = Number(draft);
  const valid = Number.isInteger(next) && next >= 1 && next <= count;
  return <Modal open onOpenChange={open => { if (!open && !disabled) close(); }} title={tr("Set priority for {0}", { 0: account })}
    description={tr("Position among all {0} accounts for this provider, including hidden and disabled accounts.", { 0: count })}>
    <form className="stack-form" onSubmit={event => {
      event.preventDefault();
      if (!disabled && valid && next !== position) move(next);
    }}>
      <label>{tr("Priority")}<input type="number" value={draft} min={1} max={count} required disabled={disabled}
        onChange={event => setDraft(event.target.value)} /></label>
      <div className="row-actions">
        <button type="submit" className="btn-add" disabled={disabled || !valid || next === position}>{tr("Save changes")}</button>
        <button type="button" className="btn-ghost" disabled={disabled} onClick={close}>{tr("Cancel")}</button>
      </div>
    </form>
  </Modal>;
}
