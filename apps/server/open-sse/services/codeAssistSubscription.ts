/**
 * Reads the subscription tier out of a Code Assist `loadCodeAssist` response:
 * a label for display and a tier id for onboarding.
 */

type JsonRecord = Record<string, unknown>;

function toRecord(value: unknown): JsonRecord {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as JsonRecord) : {};
}

function pickTierField(tier: unknown, field: "name" | "id"): string | null {
  const record = toRecord(tier);
  const value = record[field];
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function isIneligible(subscription: JsonRecord): boolean {
  const ineligible = subscription.ineligibleTiers;
  return Array.isArray(ineligible) && ineligible.length > 0;
}

function findDefaultAllowedTier(subscription: JsonRecord): JsonRecord | null {
  if (!Array.isArray(subscription.allowedTiers)) return null;
  for (const tierValue of subscription.allowedTiers) {
    const tier = toRecord(tierValue);
    if (tier.isDefault) return tier;
  }
  return null;
}

/** Display label: paid tier, else current tier, else the restricted default tier. */
export function extractCodeAssistSubscriptionTier(subscriptionInfo: unknown): string | null {
  const info = toRecord(subscriptionInfo);
  const label = (tier: unknown) => pickTierField(tier, "name") ?? pickTierField(tier, "id");

  const paid = label(info.paidTier);
  if (paid) return paid;
  if (!isIneligible(info)) return label(info.currentTier);

  const fallback = label(findDefaultAllowedTier(info));
  return fallback ? `${fallback} (Restricted)` : null;
}

/** Tier id to onboard with; always returns a value. */
export function extractCodeAssistOnboardTierId(subscriptionInfo: unknown): string {
  const info = toRecord(subscriptionInfo);
  const currentId = pickTierField(info.currentTier, "id");

  return (
    pickTierField(info.paidTier, "id") ??
    (isIneligible(info) ? null : currentId) ??
    pickTierField(findDefaultAllowedTier(info), "id") ??
    currentId ??
    "legacy-tier"
  );
}
