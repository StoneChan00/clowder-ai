/**
 * Codex display model fallback resolved through the repository's real
 * launch-config projection (home config, profiles, trusted project config,
 * `--config` CLI layers) — display-only, never used for pricing.
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';

const { resolveCodexConfiguredModel } = await import(
  '../dist/domains/cats/services/agents/providers/native-configured-model.js'
);

function fixture(trust) {
  const root = mkdtempSync(join(tmpdir(), 'codex-model-'));
  const home = join(root, 'home');
  const cwd = join(root, 'repo');
  mkdirSync(home, { recursive: true });
  mkdirSync(join(cwd, '.git'), { recursive: true });
  mkdirSync(join(cwd, '.codex'), { recursive: true });
  writeFileSync(
    join(home, 'config.toml'),
    `model = "user-model"\n[projects.${JSON.stringify(cwd)}]\ntrust_level = "${trust}"\n`,
  );
  writeFileSync(join(cwd, '.codex', 'config.toml'), 'model = "project-model"\n');
  return { root, home, cwd };
}

describe('resolveCodexConfiguredModel', () => {
  it('reads the trusted project .codex/config.toml model (native precedence)', () => {
    const f = fixture('trusted');
    try {
      assert.equal(resolveCodexConfiguredModel(f.home, f.cwd), 'project-model');
    } finally {
      rmSync(f.root, { recursive: true, force: true });
    }
  });

  it('ignores an untrusted project config and falls back to the user config', () => {
    const f = fixture('untrusted');
    try {
      assert.equal(resolveCodexConfiguredModel(f.home, f.cwd), 'user-model');
    } finally {
      rmSync(f.root, { recursive: true, force: true });
    }
  });

  it('honors --config model overrides and legacy profile models', () => {
    const f = fixture('untrusted');
    try {
      assert.equal(resolveCodexConfiguredModel(f.home, f.cwd, ['--config', 'model="cli-model"']), 'cli-model');
      writeFileSync(
        join(f.home, 'config.toml'),
        `profile = "work"\n[profiles.work]\nmodel = "profile-model"\n[projects.${JSON.stringify(f.cwd)}]\ntrust_level = "untrusted"\n`,
      );
      assert.equal(resolveCodexConfiguredModel(f.home, f.cwd), 'profile-model');
    } finally {
      rmSync(f.root, { recursive: true, force: true });
    }
  });

  it('returns undefined when no model is configured', () => {
    const home = mkdtempSync(join(tmpdir(), 'codex-model-none-'));
    try {
      assert.equal(resolveCodexConfiguredModel(home, home), undefined);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
