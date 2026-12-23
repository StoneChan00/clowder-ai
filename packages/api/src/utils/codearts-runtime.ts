/**
 * CodeArts (码道) runtime helpers for Clowder members:
 * - folder-trust registration (CodeArts refuses headless runs in untrusted cwd)
 * - per-invocation OpenCode-compatible config (MCP servers, instructions)
 */

import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';

export interface EnsureCodeArtsTrustResult {
  trusted: boolean;
  changed: boolean;
  settingsPath: string;
}

/**
 * Ensure `cwd` is allowed by CodeArts' folderTrust gate.
 *
 * CodeArts stores trusted folders in `<cli-data>/settings.json` under
 * `security.trustedFolders` (a sibling of `security.folderTrust.enabled`);
 * headless runs abort when cwd is not covered by one of those entries.
 * Preserve unrelated settings.
 */
export function ensureCodeArtsTrustedFolder(cwd: string, settingsPath: string): EnsureCodeArtsTrustResult {
  const folder = resolve(cwd);
  let settings: Record<string, unknown> = {};
  if (existsSync(settingsPath)) {
    try {
      const parsed: unknown = JSON.parse(readFileSync(settingsPath, 'utf8'));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        settings = parsed as Record<string, unknown>;
      }
    } catch {
      /* malformed settings are rewritten below with only trust fields */
    }
  }
  const security =
    settings.security && typeof settings.security === 'object' && !Array.isArray(settings.security)
      ? (settings.security as Record<string, unknown>)
      : {};
  const folderTrust =
    security.folderTrust && typeof security.folderTrust === 'object' && !Array.isArray(security.folderTrust)
      ? (security.folderTrust as Record<string, unknown>)
      : {};
  if (folderTrust.enabled === false) {
    return { trusted: true, changed: false, settingsPath };
  }
  const trustedFolders = Array.isArray(security.trustedFolders)
    ? security.trustedFolders.filter((entry): entry is string => typeof entry === 'string')
    : [];
  const alreadyTrusted = trustedFolders.some(
    (trusted) => folder === trusted || folder.startsWith(trusted.endsWith(sep) ? trusted : `${trusted}${sep}`),
  );
  if (alreadyTrusted) {
    return { trusted: true, changed: false, settingsPath };
  }

  const next = {
    ...settings,
    security: {
      ...security,
      folderTrust: {
        ...folderTrust,
        enabled: folderTrust.enabled ?? true,
      },
      trustedFolders: [...trustedFolders, folder],
    },
  };
  mkdirSync(dirname(settingsPath), { recursive: true, mode: 0o700 });
  const tempPath = `${settingsPath}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(tempPath, JSON.stringify(next, null, 2), { encoding: 'utf8', mode: 0o600 });
  renameSync(tempPath, settingsPath);
  return { trusted: true, changed: true, settingsPath };
}

export interface CodeArtsRuntimeConfigInput {
  mcp?: Record<string, unknown>;
  instructions?: readonly string[];
  permission?: Record<string, unknown>;
}

export interface CodeArtsRuntimeConfig {
  configPath: string;
  cleanup: () => void;
}

/**
 * Write a per-invocation CodeArts/OpenCode-compatible config file.
 * Returned cleanup removes the temporary directory.
 */
export function writeCodeArtsRuntimeConfig(input: CodeArtsRuntimeConfigInput): CodeArtsRuntimeConfig {
  const dir = mkdtempSync(join(tmpdir(), 'cat-cafe-codearts-'));
  const configPath = join(dir, 'opencode.json');
  const config: Record<string, unknown> = { $schema: 'https://opencode.ai/config.json' };
  if (input.mcp && Object.keys(input.mcp).length > 0) config.mcp = input.mcp;
  if (input.instructions && input.instructions.length > 0) config.instructions = [...input.instructions];
  if (input.permission && Object.keys(input.permission).length > 0) config.permission = input.permission;
  writeFileSync(configPath, JSON.stringify(config, null, 2), { encoding: 'utf8', mode: 0o600 });
  return {
    configPath,
    cleanup: () => {
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        /* best-effort cleanup */
      }
    },
  };
}
