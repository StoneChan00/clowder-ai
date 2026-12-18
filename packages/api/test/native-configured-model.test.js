/**
 * Native (members without a catalog defaultModel) model display fallback:
 * the footer should show the model the CLI itself will use instead of "unknown".
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';

const { resolveCodexConfiguredModel, resolveClaudeConfiguredModel } = await import(
  '../dist/domains/cats/services/agents/providers/native-configured-model.js'
);

describe('native configured model fallback', () => {
  it('resolves the codex config.toml model and honors --config overrides', () => {
    const home = mkdtempSync(join(tmpdir(), 'codex-model-'));
    try {
      writeFileSync(join(home, 'config.toml'), 'model = "deepseek-flash"\nmodel_provider = "deepseek"\n');
      assert.equal(resolveCodexConfiguredModel(home, home), 'deepseek-flash');
      assert.equal(resolveCodexConfiguredModel(home, home, ['--config', 'model="override"']), 'override');
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('returns undefined when the codex config declares no model', () => {
    const home = mkdtempSync(join(tmpdir(), 'codex-model-none-'));
    try {
      assert.equal(resolveCodexConfiguredModel(home, home), undefined);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('resolves the claude env override first, then settings.json model / env', () => {
    assert.equal(resolveClaudeConfiguredModel({ ANTHROPIC_MODEL: 'env-model' }, '/nonexistent'), 'env-model');
    const dir = mkdtempSync(join(tmpdir(), 'claude-settings-'));
    try {
      writeFileSync(
        join(dir, 'settings.json'),
        JSON.stringify({ model: 'deepseek-flash', env: { ANTHROPIC_MODEL: 'env-from-settings' } }),
      );
      assert.equal(resolveClaudeConfiguredModel(undefined, dir), 'deepseek-flash');
      writeFileSync(join(dir, 'settings.json'), JSON.stringify({ env: { ANTHROPIC_MODEL: 'env-from-settings' } }));
      assert.equal(resolveClaudeConfiguredModel(undefined, dir), 'env-from-settings');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
