import { readCodexLaunchProjection } from '../../../../../config/codex-launch-config.js';

const nonEmpty = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;

/**
 * Configured Codex model for display fallback, read through the repository's
 * real launch-config projection (home `config.toml`, profiles, trusted project
 * `.codex/config.toml`, `--config` CLI layers, managed layers) — the same
 * precedence Codex itself follows. Display/metadata fallback only: never used
 * for pricing or to change the launch request.
 */
export function resolveCodexConfiguredModel(
  home: string,
  cwd: string,
  args: readonly string[] = [],
  nativeHome = process.env.HOME,
): string | undefined {
  try {
    const { config } = readCodexLaunchProjection(home, cwd, args, {
      ...(nativeHome ? { nativeHome } : {}),
    });
    return nonEmpty(config.model);
  } catch {
    return undefined;
  }
}
