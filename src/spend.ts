import type { HistoryEntry } from "./daemon.js";

export interface Spend {
  cost?: number;
  currency?: string;
  tokens: number;
}

interface Usage {
  entry: HistoryEntry;
  used?: number;
  cost?: number;
  currency?: string;
}

function usages(entries: HistoryEntry[]): Usage[] {
  const out: Usage[] = [];
  for (const entry of entries) {
    const update = entry.params?.update;
    if (update?.sessionUpdate !== "usage_update") {
      continue;
    }
    const cost = update.cost as { amount?: number; currency?: string } | undefined;
    out.push({
      entry,
      ...(typeof update.used === "number" ? { used: update.used } : {}),
      ...(typeof cost?.amount === "number" ? { cost: cost.amount } : {}),
      ...(cost?.currency ? { currency: cost.currency } : {}),
    });
  }
  return out;
}

// Spend over the entries that `include` accepts. Cost is reported as a running
// total. Tokens follow budgeter: context growth, ignoring compaction drops.
export function spendOf(
  entries: HistoryEntry[],
  include: (entry: HistoryEntry) => boolean = () => true,
): Spend {
  const all = usages(entries);
  const out: Spend = { tokens: 0 };
  let total = 0;
  let used: number | undefined;
  for (const u of all) {
    const counted = include(u.entry);
    if (u.cost !== undefined) {
      if (counted) {
        out.cost = (out.cost ?? 0) + Math.max(0, u.cost - total);
        out.currency = u.currency ?? out.currency;
      }
      total = u.cost;
    }
    if (u.used !== undefined) {
      if (counted && used !== undefined) {
        out.tokens += Math.max(0, u.used - used);
      }
      used = u.used;
    }
  }
  // A lone reading has no growth to measure.
  if (all.length === 1 && include(all[0]!.entry)) {
    out.tokens = all[0]!.used ?? 0;
  }
  return out;
}

export function addSpend(a: Spend, b: Spend): Spend {
  const cost = a.cost === undefined && b.cost === undefined ? undefined : (a.cost ?? 0) + (b.cost ?? 0);
  const currency = a.currency ?? b.currency;
  return {
    tokens: a.tokens + b.tokens,
    ...(cost !== undefined ? { cost } : {}),
    ...(currency ? { currency } : {}),
  };
}

function money(amount: number, currency = "USD"): string {
  return currency === "USD" ? `$${amount.toFixed(2)}` : `${amount.toFixed(2)} ${currency}`;
}

function count(n: number): string {
  if (n >= 999_500) {
    return `${(n / 1_000_000).toFixed(1)}M`;
  }
  return n >= 1000 ? `${Math.round(n / 1000)}k` : String(n);
}

// Empty when the agent reported nothing.
export function formatSpend(spend: Spend): string {
  const parts: string[] = [];
  if (spend.cost !== undefined) {
    parts.push(money(spend.cost, spend.currency));
  }
  if (spend.tokens > 0) {
    parts.push(`${count(spend.tokens)} tokens`);
  }
  return parts.join(", ");
}
