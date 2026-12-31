import type { BatchResolveRequestEntry, BatchResolveResponse, BatchResolveResult } from "../api";
import { summarizeVerificationCounts } from "./batchAccounting";

const CHECK_CHUNK_SIZE = 8;
type Resolve = (addresses: BatchResolveRequestEntry[]) => Promise<BatchResolveResponse>;

/** Check repeated delivery locations once, but preserve every individual parcel row. */
export async function resolveManifest(
  addresses: BatchResolveRequestEntry[],
  resolve: Resolve,
  onProgress?: (checked: number, total: number) => void,
): Promise<BatchResolveResponse> {
  const byQuery = new Map<string, BatchResolveRequestEntry[]>();
  for (const row of addresses) {
    const key = (row.searchInput ?? row.rawInput).trim().replace(/\s+/g, " ").toLowerCase();
    const group = byQuery.get(key) ?? [];
    group.push(row);
    byQuery.set(key, group);
  }
  const groups = Array.from(byQuery.values());
  const resultById = new Map<string, BatchResolveResult>();
  let checked = 0;
  for (let i = 0; i < groups.length; i += CHECK_CHUNK_SIZE) {
    const chunk = groups.slice(i, i + CHECK_CHUNK_SIZE);
    let byId = new Map<string, BatchResolveResult>();
    try {
      const response = await resolve(chunk.map((group) => group[0]));
      byId = new Map(response.results.map((row) => [row.id, row]));
    } catch {
      // A transport failure should not erase already checked or remaining rows.
    }
    for (const group of chunk) {
      const resolved = byId.get(group[0].id);
      for (const entry of group) {
        resultById.set(entry.id, {
          ...(resolved ?? {
            normalizedInput: entry.searchInput ?? entry.rawInput,
            status: "unresolved",
            reason: "Address service unavailable — try again.",
            candidates: [],
          }),
          id: entry.id,
          rawInput: entry.rawInput,
        });
        checked++;
      }
    }
    onProgress?.(checked, addresses.length);
  }
  const results = addresses.map((entry) => resultById.get(entry.id)!);
  return { results, count: summarizeVerificationCounts(addresses.length, results.map((row) => row.status)) };
}
