import { mergeTokenUsage, type TokenUsage } from '../../types.js';

/**
 * Whole-turn usage shown under a reply. opencode reports per-step usage on
 * `step_finish` (`agent_loop`) events; accumulating them makes the footer's
 * "本轮用量" and throughput describe the whole turn instead of only the last step.
 */
export function accumulateTurnDisplayUsage(previous: TokenUsage | undefined, incoming: TokenUsage): TokenUsage {
  return mergeTokenUsage(previous, incoming);
}

/**
 * Add the turn wall-clock duration when the provider reported no timing, so the
 * footer can derive throughput (outputTokens / duration) for every provider.
 * Provider-reported timings (e.g. Claude's `durationApiMs`) are preserved.
 */
export function withDisplayDuration(usage: TokenUsage, elapsedMs: number): TokenUsage {
  if (usage.durationApiMs != null || usage.durationMs != null) return usage;
  return { ...usage, durationMs: Math.max(0, Math.round(elapsedMs)) };
}
