import type { Rpc } from "./acp/client.js";
import type { HistoryEntry } from "./daemon.js";
import type { Digest } from "./digest.js";

const KEY = "digest";
export const MAX_UPDATES = 10;

export interface CachedDigest {
  digest: Digest;
  throughSeq: number;
  throughAt: number;
  side: string;
  updates: number;
}

export async function readCache(rpc: Rpc, sessionId: string): Promise<CachedDigest | undefined> {
  const res = await rpc.request<{ value: CachedDigest | null }>(
    "hydra-acp/session/extension_state/get",
    { sessionId, key: KEY },
  );
  return res.value ?? undefined;
}

export async function writeCache(rpc: Rpc, sessionId: string, value: CachedDigest): Promise<void> {
  await rpc.request("hydra-acp/session/extension_state/set", { sessionId, key: KEY, value });
}

// A rewind removes the covered entry, or puts another one at its seq.
export function stillValid(
  cached: CachedDigest,
  side: string,
  entries: HistoryEntry[],
): boolean {
  return (
    cached.side === side &&
    entries.some((e) => e.seq === cached.throughSeq && e.recordedAt === cached.throughAt)
  );
}
