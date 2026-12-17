/**
 * Message-footer display usage helpers:
 * - opencode reports per-step usage; accumulate into the whole-turn total and
 *   re-derive totalTokens from the accumulated input/output.
 * - the whole-turn wall clock is display-only (turnWallClockMs); provider
 *   durationMs/durationApiMs stay provider-reported.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

const { accumulateTurnDisplayUsage, withTurnWallClock } = await import(
  '../dist/domains/cats/services/agents/invocation/display-usage.js'
);
const { mergeTokenUsage } = await import('../dist/domains/cats/services/types.js');

describe('display usage helpers', () => {
  it('accumulates per-step usage and re-derives totalTokens even when a later step omits it', () => {
    const first = accumulateTurnDisplayUsage(undefined, {
      inputTokens: 100,
      outputTokens: 10,
      cacheReadTokens: 50,
      totalTokens: 110,
    });
    const second = accumulateTurnDisplayUsage(first, {
      inputTokens: 200,
      outputTokens: 20,
      cacheReadTokens: 120,
    });
    assert.deepStrictEqual(second, {
      inputTokens: 300,
      outputTokens: 30,
      cacheReadTokens: 170,
      totalTokens: 330,
    });
  });

  it('records the wall clock separately and never writes provider durationMs', () => {
    const wall = withTurnWallClock({ outputTokens: 100 }, 2500);
    assert.deepStrictEqual(wall, { outputTokens: 100, turnWallClockMs: 2500 });
    assert.equal(wall.durationMs, undefined);

    const provider = withTurnWallClock({ outputTokens: 100, durationApiMs: 1000, durationMs: 4000 }, 9999);
    assert.equal(provider.durationApiMs, 1000);
    assert.equal(provider.durationMs, 4000);
    assert.equal(provider.turnWallClockMs, 9999);
  });

  it('keeps the latest turnWallClockMs (not summed) when merging snapshots', () => {
    const merged = mergeTokenUsage(
      { turnWallClockMs: 100, outputTokens: 1 },
      { turnWallClockMs: 200, outputTokens: 2 },
    );
    assert.equal(merged.turnWallClockMs, 200);
    assert.equal(merged.outputTokens, 3);
  });
});
