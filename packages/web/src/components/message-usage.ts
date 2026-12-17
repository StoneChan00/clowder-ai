import type { TokenUsage } from '@/stores/chat-types';

/**
 * dsh-web-style per-message usage breakdown.
 *
 * `TokenUsage.inputTokens` is normalized across providers as TOTAL prompt input
 * (fresh + cache read + cache write), so the uncached input is derived by
 * subtracting the cache portions. `totalTokens` falls back to input + output.
 */
export interface MessageUsageSummary {
  totalTokens?: number;
  uncachedInputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  outputTokens?: number;
  /** Cache hit ratio over total input, 0–100, rounded to 1 decimal. */
  cacheHitPercent?: number;
  /** Output tokens per second over the provider/turn duration, rounded to 1 decimal. */
  tokensPerSecond?: number;
}

const round1 = (n: number) => Math.round(n * 10) / 10;

export function summarizeMessageUsage(usage?: TokenUsage | null): MessageUsageSummary | null {
  if (!usage) return null;
  const input = typeof usage.inputTokens === 'number' ? usage.inputTokens : undefined;
  const output = typeof usage.outputTokens === 'number' ? usage.outputTokens : undefined;
  const reportedTotal = typeof usage.totalTokens === 'number' ? usage.totalTokens : undefined;
  if (input == null && output == null && reportedTotal == null) return null;

  const cacheRead = usage.cacheReadTokens ?? 0;
  const cacheWrite = usage.cacheCreationTokens ?? 0;
  const totalTokens = reportedTotal ?? (input ?? 0) + (output ?? 0);
  const uncachedInputTokens = input != null ? Math.max(0, input - cacheRead - cacheWrite) : undefined;
  const cacheHitPercent = input != null && input > 0 && cacheRead > 0 ? round1((cacheRead / input) * 100) : undefined;

  const durationMs = usage.durationApiMs ?? usage.durationMs;
  const tokensPerSecond =
    output != null && output > 0 && typeof durationMs === 'number' && durationMs > 0
      ? round1(output / (durationMs / 1000))
      : undefined;

  return {
    totalTokens,
    ...(input != null ? { uncachedInputTokens } : {}),
    ...(input != null || output != null ? { cacheReadTokens: cacheRead, cacheWriteTokens: cacheWrite } : {}),
    ...(output != null ? { outputTokens: output } : {}),
    ...(cacheHitPercent != null ? { cacheHitPercent } : {}),
    ...(tokensPerSecond != null ? { tokensPerSecond } : {}),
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
