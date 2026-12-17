/**
 * Route span token aggregation across invocation_usage payloads:
 * cumulative_turn snapshots (opencode multi-step agent_loop) replace the cat's
 * previous snapshot instead of being summed; per-message usage stays additive.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

const { routeUsageDelta } = await import('../dist/domains/cats/services/agents/routing/route-usage-totals.js');

describe('routeUsageDelta', () => {
  it('keeps the latest cumulative_turn snapshot instead of summing snapshots', () => {
    const byCat = new Map();
    let total = 0;
    for (const tokens of [100, 300, 600]) {
      total += routeUsageDelta({ inputTokens: tokens - 20, outputTokens: 20 }, 'cumulative_turn', 'opencode-1', byCat);
    }
    assert.equal(total, 600);
  });

  it('stays additive for plain per-message usage payloads', () => {
    const byCat = new Map();
    let total = 0;
    total += routeUsageDelta({ inputTokens: 100, outputTokens: 10 }, undefined, 'claude', byCat);
    total += routeUsageDelta({ inputTokens: 200, outputTokens: 20 }, undefined, 'claude', byCat);
    assert.equal(total, 330);
  });

  it('tracks cumulative snapshots independently per cat', () => {
    const byCat = new Map();
    let total = 0;
    total += routeUsageDelta({ inputTokens: 100 }, 'cumulative_turn', 'a', byCat);
    total += routeUsageDelta({ inputTokens: 50 }, 'cumulative_turn', 'b', byCat);
    total += routeUsageDelta({ inputTokens: 300 }, 'cumulative_turn', 'a', byCat);
    assert.equal(total, 350);
  });
});
