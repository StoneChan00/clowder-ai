import { describe, expect, it } from 'vitest';
import {
  formatCacheHitPercent,
  formatExactTokens,
  formatTokensPerSecond,
  summarizeMessageUsage,
} from '../message-usage';

describe('summarizeMessageUsage', () => {
  it('derives the dsh-web-style breakdown from normalized total-input usage', () => {
    const summary = summarizeMessageUsage({
      inputTokens: 456_669, // fresh + cache read + cache write
      outputTokens: 1_762,
      cacheReadTokens: 455_808,
      cacheCreationTokens: 0,
      durationApiMs: 8_810,
    });
    expect(summary).toEqual({
      totalTokens: 458_431,
      uncachedInputTokens: 861,
      cacheReadTokens: 455_808,
      cacheWriteTokens: 0,
      outputTokens: 1_762,
      cacheHitPercent: 99.8,
      tokensPerSecond: 200,
    });
  });

  it('keeps unreported cache fields unknown instead of showing 0', () => {
    const summary = summarizeMessageUsage({ inputTokens: 1_000, outputTokens: 50 });
    expect(summary).toEqual({ totalTokens: 1_050, uncachedInputTokens: 1_000, outputTokens: 50 });
    expect(summary?.cacheReadTokens).toBeUndefined();
    expect(summary?.cacheWriteTokens).toBeUndefined();
    expect(summary?.cacheHitPercent).toBeUndefined();
  });

  it('reports provider timing as throughput and the wall clock as a separate average', () => {
    const provider = summarizeMessageUsage({ outputTokens: 1_000, durationMs: 100_000, durationApiMs: 5_000 });
    expect(provider?.tokensPerSecond).toBe(200);
    expect(provider?.turnAverageTokensPerSecond).toBeUndefined();

    const wallClock = summarizeMessageUsage({ outputTokens: 1_000, turnWallClockMs: 20_000 });
    expect(wallClock?.tokensPerSecond).toBeUndefined();
    expect(wallClock?.turnAverageTokensPerSecond).toBe(50);

    const both = summarizeMessageUsage({ outputTokens: 1_000, durationApiMs: 5_000, turnWallClockMs: 20_000 });
    expect(both?.tokensPerSecond).toBe(200);
    expect(both?.turnAverageTokensPerSecond).toBe(50);
  });

  it('does not treat cross-turn cumulative usage as this turn nor compute per-turn rates', () => {
    const summary = summarizeMessageUsage({
      inputTokens: 10_000,
      outputTokens: 500,
      durationMs: 5_000,
      turnWallClockMs: 8_000,
      isCumulativeUsage: true,
    });
    expect(summary?.totalTokens).toBe(10_500);
    expect(summary?.cumulative).toBe(true);
    expect(summary?.tokensPerSecond).toBeUndefined();
    expect(summary?.turnAverageTokensPerSecond).toBeUndefined();
  });

  it('keeps a reported totalTokens and returns null when there is no token data', () => {
    expect(summarizeMessageUsage({ totalTokens: 123, outputTokens: 10 })?.totalTokens).toBe(123);
    expect(summarizeMessageUsage(undefined)).toBeNull();
    expect(summarizeMessageUsage({ costUsd: 0.01 })).toBeNull();
  });
});

describe('usage formatting', () => {
  it('formats exact tokens, cache hit and throughput', () => {
    expect(formatExactTokens(458_431)).toBe('458,431');
    expect(formatCacheHitPercent(99.8)).toBe('99.8%');
    expect(formatTokensPerSecond(200)).toBe('200.0 tok/s');
  });
});
