import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parse as parseToml } from 'smol-toml';
import { codexCliConfig } from '../../../../../config/codex-launch-config.js';

const nonEmpty = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function readTomlFile(path: string): Record<string, unknown> | undefined {
  try {
    return parseToml(readFileSync(path, 'utf8')) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

function profileFlag(args: readonly string[]): string | undefined {
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (flag === '--profile' || flag === '-p') return nonEmpty(args[i + 1]);
    if (flag.startsWith('--profile=')) return nonEmpty(flag.slice(10));
    if (flag.startsWith('-p') && flag.length > 2) return nonEmpty(flag.slice(2));
  }
  return undefined;
}

/**
 * Model the Codex CLI will use when the invocation omits `--model`/`model`
 * (native codex members whose catalog `defaultModel` is empty). Best-effort
 * display/metadata fallback from the same sources Codex reads for this launch:
 * `--config model=…`, the selected profile, then top-level `config.toml`.
 * Never used to change the launch request.
 */
export function resolveCodexConfiguredModel(
  home: string,
  _cwd: string,
  args: readonly string[] = [],
): string | undefined {
  try {
    const fromCli = nonEmpty(codexCliConfig(args).model);
    if (fromCli) return fromCli;
  } catch {
    // Malformed CLI config: fall back to the config file below.
  }
  const config = readTomlFile(join(home, 'config.toml'));
  if (!config) return undefined;
  const profile = profileFlag(args) ?? nonEmpty(config.profile);
  if (profile) {
    const inline = record(record(config.profiles)?.[profile]);
    const inlineModel = nonEmpty(inline?.model);
    if (inlineModel) return inlineModel;
    const separateModel = nonEmpty(readTomlFile(join(home, `${profile}.config.toml`))?.model);
    if (separateModel) return separateModel;
  }
  return nonEmpty(config.model);
}

/**
 * Model the Claude CLI will use when the invocation omits `--model` and the
 * env override: `ANTHROPIC_MODEL` from the invocation env, then the user's
 * `~/.claude/settings.json` (`model` or `env.ANTHROPIC_MODEL`) which the CLI
 * reads itself. Display/metadata fallback only — never used to change the
 * launch request.
 */
export function resolveClaudeConfiguredModel(
  env?: Record<string, string | undefined>,
  configDir = process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude'),
): string | undefined {
  const fromEnv = nonEmpty(env?.ANTHROPIC_MODEL);
  if (fromEnv) return fromEnv;
  try {
    const settings = record(JSON.parse(readFileSync(join(configDir, 'settings.json'), 'utf8')));
    return nonEmpty(settings?.model) ?? nonEmpty(record(settings?.env)?.ANTHROPIC_MODEL);
  } catch {
    return undefined;
  }
}
