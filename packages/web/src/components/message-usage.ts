import type { TokenUsage } from '@/stores/chat-types';

/**
 * dsh-web-style per-message usage breakdown.
 *
 * `TokenUsage.inputTokens` is normalized across providers as TOTAL prompt input
 * (fresh + cache read + cache write), so the uncached input subtracts the cache
 * portions that were actually reported. Missing cache fields stay unknown
 * (omitted), never fabricated as 0.
 */
export interface MessageUsageSummary {
  totalTokens?: number;
  uncachedInputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  outputTokens?: number;
  /** Cache hit ratio over total input, 0–100, rounded to 1 decimal. */
  cacheHitPercent?: number;
  /** Output tokens per second over provider-reported timing (`durationApiMs ?? durationMs`). */
  tokensPerSecond?: number;
  /** Output tokens per second over the display-only whole-turn wall clock (includes tool time). */
  turnAverageTokensPerSecond?: number;
  /** True when the provider reports cross-turn cumulative usage (not this turn's). */
  cumulative?: boolean;
}

const round1 = (n: number) => Math.round(n * 10) / 10;
const rate = (output: number | undefined, durationMs: number | undefined): number | undefined =>
  output != null && output > 0 && typeof durationMs === 'number' && durationMs > 0
    ? round1(output / (durationMs / 1000))
    : undefined;

export function summarizeMessageUsage(usage?: TokenUsage | null): MessageUsageSummary | null {
  if (!usage) return null;
  const input = typeof usage.inputTokens === 'number' ? usage.inputTokens : undefined;
  const output = typeof usage.outputTokens === 'number' ? usage.outputTokens : undefined;
  const reportedTotal = typeof usage.totalTokens === 'number' ? usage.totalTokens : undefined;
  if (input == null && output == null && reportedTotal == null) return null;

  const cumulative = usage.isCumulativeUsage === true;
  const cacheRead = typeof usage.cacheReadTokens === 'number' ? usage.cacheReadTokens : undefined;
  const cacheWrite = typeof usage.cacheCreationTokens === 'number' ? usage.cacheCreationTokens : undefined;
  const totalTokens = reportedTotal ?? (input ?? 0) + (output ?? 0);
  const uncachedInputTokens = input != null ? Math.max(0, input - (cacheRead ?? 0) - (cacheWrite ?? 0)) : undefined;
  const cacheHitPercent =
    input != null && input > 0 && cacheRead != null && cacheRead > 0 ? round1((cacheRead / input) * 100) : undefined;

  // Cross-turn cumulative usage is not this turn's spend, so no per-turn rates.
  const tokensPerSecond = cumulative ? undefined : rate(output, usage.durationApiMs ?? usage.durationMs);
  const turnAverageTokensPerSecond = cumulative ? undefined : rate(output, usage.turnWallClockMs);

  return {
    totalTokens,
    ...(input != null ? { uncachedInputTokens } : {}),
    ...(cacheRead != null ? { cacheReadTokens: cacheRead } : {}),
    ...(cacheWrite != null ? { cacheWriteTokens: cacheWrite } : {}),
    ...(output != null ? { outputTokens: output } : {}),
    ...(cacheHitPercent != null ? { cacheHitPercent } : {}),
    ...(tokensPerSecond != null ? { tokensPerSecond } : {}),
    ...(turnAverageTokensPerSecond != null ? { turnAverageTokensPerSecond } : {}),
    ...(cumulative ? { cumulative: true } : {}),
  };
}

/** Exact integer with thousands separators, e.g. 458431 → "458,431". */
export function formatExactTokens(value: number): string {
  return Math.round(value).toLocaleString('en-US');
}

export function formatCacheHitPercent(percent: number): string {
  return `${percent.toFixed(1)}%`;
}

export function formatTokensPerSecond(tokensPerSecond: number): string {
  return `${tokensPerSecond.toFixed(1)} tok/s`;
}
