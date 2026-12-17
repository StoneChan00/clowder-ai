/**
 * Message-footer display usage helpers:
 * - opencode reports per-step usage; accumulate into the whole-turn total.
 * - add a fallback turn duration only when the provider reported none.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

const { accumulateTurnDisplayUsage, withDisplayDuration } = await import(
  '../dist/domains/cats/services/agents/invocation/display-usage.js'
);

describe('display usage helpers', () => {
  it('accumulates per-step usage into a whole-turn total', () => {
    const first = accumulateTurnDisplayUsage(undefined, {
      inputTokens: 100,
      outputTokens: 10,
      cacheReadTokens: 50,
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
    });
  });

  it('adds a fallback turn duration only when the provider reported no timing', () => {
    assert.equal(withDisplayDuration({ outputTokens: 100 }, 2500).durationMs, 2500);
    const withApiDuration = withDisplayDuration({ outputTokens: 100, durationApiMs: 1000 }, 9999);
    assert.equal(withApiDuration.durationApiMs, 1000);
    assert.equal(withApiDuration.durationMs, undefined);
    const withTotalDuration = withDisplayDuration({ outputTokens: 100, durationMs: 4000 }, 9999);
    assert.equal(withTotalDuration.durationMs, 4000);
  });
});
