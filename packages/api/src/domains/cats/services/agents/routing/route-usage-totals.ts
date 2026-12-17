/**
 * Route-level token aggregation for tracing. `invocation_usage` payloads are
 * either per-message deltas or whole-turn cumulative snapshots
 * (`usageScope: 'cumulative_turn'`, e.g. opencode per-step agent_loop
 * emissions). A cumulative snapshot replaces that cat's previous snapshot;
 * summing snapshots would over-count (100 + 300 + 600 = 1000 instead of 600).
 */
export function routeUsageDelta(
  usage: { inputTokens?: number; outputTokens?: number },
  usageScope: unknown,
  catId: string | null | undefined,
  cumulativeByCat: Map<string, number>,
): number {
  const tokens = (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0);
  if (usageScope !== 'cumulative_turn') return tokens;
  const key = catId ?? 'unknown';
  const previous = cumulativeByCat.get(key) ?? 0;
  cumulativeByCat.set(key, tokens);
  return tokens - previous;
}
