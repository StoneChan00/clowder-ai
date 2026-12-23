/**
 * CodeArts (码道) CLI path resolution.
 *
 * CodeArts is an OpenCode-derived CLI installed under `~/.codeartsdoer`.
 * The OS wrapper (`codearts` / `codearts.cmd`) points at
 * `~/.codeartsdoer/installers/bin/codearts(.exe)`.
 */

import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { resolveCliCommand } from './cli-resolve.js';

export interface CodeArtsPaths {
  /** CodeArts user home (`~/.codeartsdoer`). */
  home: string;
  /** Kernel data dir (`~/.codeartsdoer/cli-data`). */
  cliDataDir: string;
  /** Kernel config dir (`~/.codeartsdoer`). */
  configDir: string;
  /** Kernel state dir (`~/.codeartsdoer/state`). */
  stateDir: string;
  settingsPath: string;
  authPath: string;
  /** CodeArts' own default CLI config (read in addition to OPENCODE_CONFIG). */
  wrapperConfigPath: string;
  executable: string | null;
}

function codeArtsExecutableName(platform: NodeJS.Platform): string {
  return platform === 'win32' ? 'codearts.exe' : 'codearts';
}

function deriveExecutableFromCommand(commandPath: string, platform: NodeJS.Platform): string {
  if (/\.exe$/i.test(commandPath)) return commandPath;
  const siblingExe = join(dirname(commandPath), 'bin', codeArtsExecutableName(platform));
  if (existsSync(siblingExe)) return siblingExe;
  return commandPath;
}

export function resolveCodeArtsExecutable(
  home = join(homedir(), '.codeartsdoer'),
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string | null {
  const override = env.CAT_CAFE_CODEARTS_BIN?.trim();
  if (override) return override;
  const installed = join(home, 'installers', 'bin', codeArtsExecutableName(platform));
  if (existsSync(installed)) return installed;
  const hit = resolveCliCommand('codearts');
  return hit ? deriveExecutableFromCommand(hit, platform) : null;
}

export function resolveCodeArtsPaths(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): CodeArtsPaths {
  const home = env.CAT_CAFE_CODEARTS_HOME?.trim() || join(homedir(), '.codeartsdoer');
  const cliDataDir = env.CAT_CAFE_CODEARTS_DATA_DIR?.trim() || join(home, 'cli-data');
  const configDir = env.CAT_CAFE_CODEARTS_CONFIG_DIR?.trim() || home;
  const stateDir = env.CAT_CAFE_CODEARTS_STATE_DIR?.trim() || join(home, 'state');
  return {
    home,
    cliDataDir,
    configDir,
    stateDir,
    settingsPath: env.CAT_CAFE_CODEARTS_SETTINGS_PATH?.trim() || join(cliDataDir, 'settings.json'),
    authPath: env.CAT_CAFE_CODEARTS_AUTH_PATH?.trim() || join(cliDataDir, 'auth.json'),
    wrapperConfigPath: join(configDir, 'codearts_cli.json'),
    executable: resolveCodeArtsExecutable(home, env, platform),
  };
}
