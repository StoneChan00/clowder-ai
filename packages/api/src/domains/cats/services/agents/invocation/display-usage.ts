import { mergeTokenUsage, type TokenUsage } from '../../types.js';

/**
 * Whole-turn usage shown under a reply. opencode reports per-step usage on
 * `step_finish` (`agent_loop`) events; accumulating them makes the footer's
 * "本轮用量" describe the whole turn instead of only the last step.
 * `totalTokens` is re-derived from the accumulated input/output so a step that
 * omits `totalTokens` cannot leave a stale earlier value behind.
 */
export function accumulateTurnDisplayUsage(previous: TokenUsage | undefined, incoming: TokenUsage): TokenUsage {
  const merged = mergeTokenUsage(previous, incoming);
  if (merged.inputTokens != null || merged.outputTokens != null) {
    return { ...merged, totalTokens: (merged.inputTokens ?? 0) + (merged.outputTokens ?? 0) };
  }
  return merged;
}

/**
 * Record the whole-turn wall clock as its own display-only field. It includes
 * CLI startup and tool time, so it must never be written into the
 * provider-semantic `durationMs` (existing reply records read that as provider
 * duration). The footer labels a wall-clock-derived speed as an average that
 * includes tool time.
 */
export function withTurnWallClock(usage: TokenUsage, elapsedMs: number): TokenUsage {
  return { ...usage, turnWallClockMs: Math.max(0, Math.round(elapsedMs)) };
}
