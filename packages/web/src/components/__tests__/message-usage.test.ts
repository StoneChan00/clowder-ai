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

  it('falls back to input + output when totalTokens is absent and prefers durationApiMs', () => {
    const summary = summarizeMessageUsage({
      inputTokens: 1_000,
      outputTokens: 500,
      cacheReadTokens: 250,
      durationMs: 100_000,
      durationApiMs: 5_000,
    });
    expect(summary?.totalTokens).toBe(1_500);
    expect(summary?.uncachedInputTokens).toBe(750);
    expect(summary?.cacheHitPercent).toBe(25);
    expect(summary?.tokensPerSecond).toBe(100);
  });

  it('keeps a reported totalTokens and omits throughput without a duration', () => {
    const summary = summarizeMessageUsage({ totalTokens: 123, outputTokens: 10 });
    expect(summary?.totalTokens).toBe(123);
    expect(summary?.uncachedInputTokens).toBeUndefined();
    expect(summary?.tokensPerSecond).toBeUndefined();
  });

  it('returns null when there is no token data', () => {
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
