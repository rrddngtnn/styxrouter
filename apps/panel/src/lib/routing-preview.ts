import { api } from "./api.ts";
import type { useTranslator } from "./useTranslator.ts";

interface Candidate {
  id: string;
  name: string | null;
  eligible: boolean;
  reason: string;
  tags: string[];
  priority: number | null;
}

interface Step {
  stepIndex: number;
  rawTarget: string;
  provider: string;
  model: string;
}

export interface RoutingPreview {
  target: string;
  isCombo: boolean;
  strategy: string;
  winner: (Step & { accountId: string; accountName: string | null }) | null;
  steps: Array<Step & {
    accountStrategy?: string;
    overridden?: boolean;
    requiresLiveRouting?: boolean;
    eligibleCount: number;
    selectedAccountId: string | null;
    selectedAccountName: string | null;
    candidates: Candidate[];
  }>;
}

export const previewRouting = (target: string) => api.post<RoutingPreview>("/api/routing/dry-run", { target });

/** No predicted winner is different from having no eligible accounts. */
export function liveRoutingNote(result: RoutingPreview) {
  if (result.steps.some(step => step.requiresLiveRouting)) return "This target needs live routing to determine the account.";
  if (result.steps.some(step => step.eligibleCount > 0)) return "Eligible accounts found. The final choice depends on live routing.";
  return null;
}

export function previewReason(reason: string, tr: ReturnType<typeof useTranslator>) {
  const duration = /^account cooldown \((\d+)s remaining\)$/.exec(reason);
  if (duration) return tr("account cooldown ({0}s remaining)", { 0: duration[1] });
  const detail = /^(quota policy|missing required tag) \((.+)\)$/.exec(reason);
  if (detail) return tr(`${detail[1]} ({0})`, { 0: detail[2] });
  return tr(reason);
}
