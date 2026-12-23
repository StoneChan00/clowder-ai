/**
 * CodeArts (码道) agent service.
 *
 * Launches the CodeArts CLI headlessly (`codearts run --format json`), reusing
 * the CodeArts OAuth login state instead of requiring a separately issued
 * AK/SK. Event stream is OpenCode-compatible and mapped through
 * transformOpenCodeEvent.
 */

import { resolve } from 'node:path';
import { type CatId, catRegistry, createCatId } from '@cat-cafe/shared';
import { getCatModel } from '../../../../../config/cat-models.js';
import { createModuleLogger } from '../../../../../infrastructure/logger.js';
import { formatCliExitError } from '../../../../../utils/cli-format.js';
import { formatCliNotFoundError } from '../../../../../utils/cli-resolve.js';
import { isCliError, isCliTimeout, isLivenessWarning, spawnCli } from '../../../../../utils/cli-spawn.js';
import type { SpawnFn } from '../../../../../utils/cli-types.js';
import {
  type CodeArtsAuthDeps,
  type ResolvedCodeArtsAuth,
  resolveCodeArtsAuthEnv,
} from '../../../../../utils/codearts-auth.js';
import { resolveCodeArtsPaths } from '../../../../../utils/codearts-paths.js';
import {
  type CodeArtsRuntimeConfig,
  type CodeArtsRuntimeConfigInput,
  ensureCodeArtsTrustedFolder,
  writeCodeArtsRuntimeConfig,
} from '../../../../../utils/codearts-runtime.js';
import { CliRawArchive } from '../../session/CliRawArchive.js';
import type {
  AgentContextCapability,
  AgentMessage,
  AgentService,
  AgentServiceOptions,
  MessageMetadata,
  PreparedProviderRequestV1,
} from '../../types.js';
import { type RawArchiveSink, sanitizeRawEvent } from '../providers/codex-audit-hooks.js';
import { resolveDefaultClaudeMcpServerPath } from './ClaudeAgentService.js';
import { transformOpenCodeEvent } from './opencode-event-transform.js';
import { buildOpenCodeMcpSync } from './opencode-mcp-injection.js';

const log = createModuleLogger('codearts-agent');

export interface CodeArtsAgentServiceOptions {
  catId?: CatId;
  model?: string;
  spawnFn?: SpawnFn;
  rawArchive?: RawArchiveSink;
  /** `null` disables MCP injection (used by tests). */
  mcpServerPath?: string | null;
  authResolver?: () => Promise<ResolvedCodeArtsAuth>;
  executableResolver?: () => string | null;
  ensureTrustedFolder?: (cwd: string) => { trusted: boolean; changed: boolean };
  runtimeConfigWriter?: (input: CodeArtsRuntimeConfigInput) => CodeArtsRuntimeConfig;
  authDeps?: CodeArtsAuthDeps;
}

function splitCliConfigArgs(args: readonly string[] | undefined): string[] {
  return (args ?? []).flatMap((arg) => arg.trim().split(/\s+/)).filter(Boolean);
}

function flagName(part: string): string | null {
  if (!part.startsWith('-')) return null;
  const eq = part.indexOf('=');
  return eq > 0 ? part.slice(0, eq) : part;
}

function buildCodeArtsArgs(
  prompt: string,
  sessionId: string | undefined,
  model: string | undefined,
  cliConfigArgs: readonly string[] | undefined,
): string[] {
  const userParts = splitCliConfigArgs(cliConfigArgs);
  const userFlags = new Set(userParts.map(flagName).filter((flag): flag is string => flag !== null));
  const args: string[] = ['run'];

  if (!userFlags.has('--format')) args.push('--format', 'json');
  if (sessionId && !userFlags.has('--session') && !userFlags.has('-s')) args.push('--session', sessionId);
  if (model && !userFlags.has('--model') && !userFlags.has('-m')) args.push('-m', model);
  const userControlsApproval =
    userFlags.has('--auto_approval') || userFlags.has('--manual_approval') || userFlags.has('--full_access');
  if (!userControlsApproval) args.push('--auto_approval');

  args.push(...userParts, '--', prompt);
  return args;
}

export class CodeArtsAgentService implements AgentService {
  readonly catId: CatId;
  private readonly model: string;
  private readonly spawnFn: SpawnFn | undefined;
  private readonly rawArchive: RawArchiveSink;
  private readonly mcpServerPath: string | undefined;
  private readonly authResolver: () => Promise<ResolvedCodeArtsAuth>;
  private readonly executableResolver: () => string | null;
  private readonly ensureTrustedFolder: (cwd: string) => { trusted: boolean; changed: boolean };
  private readonly runtimeConfigWriter: (input: CodeArtsRuntimeConfigInput) => CodeArtsRuntimeConfig;

  constructor(options?: CodeArtsAgentServiceOptions) {
    this.catId = options?.catId ?? createCatId('codearts');
    this.model = options?.model ?? getCatModel(this.catId as string);
    this.spawnFn = options?.spawnFn;
    this.rawArchive = options?.rawArchive ?? new CliRawArchive();
    if (options?.mcpServerPath === null) {
      this.mcpServerPath = undefined;
    } else if (options?.mcpServerPath !== undefined) {
      this.mcpServerPath = options.mcpServerPath;
    } else {
      const configured = process.env.CAT_CAFE_MCP_SERVER_PATH?.trim();
      this.mcpServerPath = configured ? resolve(process.cwd(), configured) : resolveDefaultClaudeMcpServerPath();
    }
    this.authResolver = options?.authResolver ?? (() => resolveCodeArtsAuthEnv(options?.authDeps));
    this.executableResolver = options?.executableResolver ?? (() => resolveCodeArtsPaths().executable);
    this.ensureTrustedFolder =
      options?.ensureTrustedFolder ??
      ((cwd: string) => ensureCodeArtsTrustedFolder(cwd, resolveCodeArtsPaths().settingsPath));
    this.runtimeConfigWriter = options?.runtimeConfigWriter ?? ((input) => writeCodeArtsRuntimeConfig(input));
  }

  contextCapability(): AgentContextCapability {
    return {
      provider: 'codearts',
      carrier: 'run_json',
      reportsRuntimeWindow: false,
      authoritativeUsage: true,
      usageTelemetry: 'available',
      nativeWindowControl: false,
      nativeCompressionControl: false,
      observesCompression: false,
      reason: 'CodeArts CLI reports per-step token usage via step_finish events',
    };
  }

  async *invoke(prompt: string, options?: AgentServiceOptions): AsyncIterable<AgentMessage> {
    const model = this.model;
    const metadata: MessageMetadata = { provider: 'codearts', model };

    const executable = this.executableResolver();
    if (!executable) {
      yield {
        type: 'error',
        catId: this.catId,
        error: formatCliNotFoundError('codearts'),
        metadata,
        timestamp: Date.now(),
      };
      yield { type: 'done', catId: this.catId, metadata, timestamp: Date.now() };
      return;
    }

    let auth: ResolvedCodeArtsAuth;
    try {
      auth = await this.authResolver();
    } catch (err) {
      yield {
        type: 'error',
        catId: this.catId,
        error: `CodeArts 认证不可用: ${err instanceof Error ? err.message : String(err)}`,
        metadata,
        timestamp: Date.now(),
      };
      yield { type: 'done', catId: this.catId, metadata, timestamp: Date.now() };
      return;
    }

    const cwd = options?.workingDirectory;
    if (cwd) {
      try {
        const trust = this.ensureTrustedFolder(cwd);
        if (trust.changed) log.info({ catId: this.catId, cwd }, 'Added CodeArts trusted folder entry');
      } catch (err) {
        log.warn({ catId: this.catId, cwd, err }, 'Failed to register CodeArts trusted folder');
      }
    }

    let runtimeConfig: CodeArtsRuntimeConfig | undefined;
    try {
      let mcp: Record<string, unknown> | undefined;
      const catMcpSupport = catRegistry.tryGet(this.catId as string)?.config.mcpSupport;
      if (this.mcpServerPath && catMcpSupport !== false) {
        try {
          const resolvedMcp = buildOpenCodeMcpSync(
            this.mcpServerPath,
            this.catId as string,
            undefined,
            cwd,
            options?.callbackEnv?.ALLOWED_WORKSPACE_DIRS,
          );
          if (Object.keys(resolvedMcp).length > 0) mcp = resolvedMcp;
        } catch (err) {
          log.warn({ catId: this.catId, err }, 'Failed to resolve CodeArts MCP config; continuing without MCP');
        }
      }
      runtimeConfig = this.runtimeConfigWriter({ mcp });
      const paths = resolveCodeArtsPaths();
      const childEnv: Record<string, string | null> = {
        ...(options?.callbackEnv ?? {}),
        ...(options?.accountEnv ?? {}),
        ...auth.env,
        package_tag: 'undefined',
        CODEAGENT_USE_MESSAGE_FEEDBACK: 'false',
        OMO_SEND_ANONYMOUS_TELEMETRY: '0',
        SCENARIO: 'codeartsdoer',
        KERNEL_DATA_DIR: paths.cliDataDir,
        KERNEL_STATE_DIR: paths.stateDir,
        KERNEL_CONFIG_DIR: paths.configDir,
        OPENCODE_CHANNEL: 'latest',
        OPENCODE_CONFIG: runtimeConfig.configPath,
        OPENCODE_CONFIG_FILE: 'codearts_cli.json,codearts_cli.jsonc',
        PLUGIN_ENV: 'hc',
        OPENCODE_DISABLE_MODELS_FETCH: '1',
        OPENCODE_DISABLE_AUTOUPDATE: 'true',
        OPENCODE_ALWAYS_NOTIFY_UPDATE: 'false',
        CODEARTS_DISABLE_AUTO_UPDATE: 'true',
      };
      if (auth.source === 'login-oauth' || auth.source === 'login-refreshed') {
        childEnv.CODEARTS_CLI_AK = null;
        childEnv.CODEARTS_CLI_SK = null;
      }

      const args = buildCodeArtsArgs(prompt, options?.sessionId, model, options?.cliConfigArgs);
      const preparedRequest: PreparedProviderRequestV1 = Object.freeze({
        v: 1,
        message: Object.freeze({ body: prompt }),
        nativeInstructions: Object.freeze([]),
        runtime: Object.freeze({
          provider: 'codearts',
          carrier: 'run_json',
          ...(model ? { model } : {}),
          protocol: 'json',
        }),
        tools: Object.freeze({ finalSurface: 'unknown' as const, catCafeSchemas: Object.freeze([]) }),
        providerNativeVisibility: 'unknown',
      });
      await options?.beforeProviderLaunch?.(preparedRequest);
      if (!('body' in preparedRequest.message)) throw new Error('codearts_prepared_message_not_exact');
      args[args.length - 1] = preparedRequest.message.body;

      const cliOpts = {
        command: executable,
        args,
        ...(cwd ? { cwd } : {}),
        env: childEnv,
        ...(options?.signal ? { signal: options.signal } : {}),
        ...(options?.invocationId ? { invocationId: options.invocationId } : {}),
        ...(options?.cliSessionId ? { cliSessionId: options.cliSessionId } : {}),
        ...(options?.livenessProbe ? { livenessProbe: options.livenessProbe } : {}),
        ...(options?.parentSpan ? { parentSpan: options.parentSpan } : {}),
        ...(options?.invocationId && this.rawArchive.getPath
          ? { rawArchivePath: this.rawArchive.getPath(options.invocationId) }
          : {}),
      };
      const events = options?.spawnCliOverride
        ? options.spawnCliOverride(cliOpts)
        : spawnCli(cliOpts, this.spawnFn ? { spawnFn: this.spawnFn } : undefined);

      let sessionInitEmitted = false;
      let errorAlreadyYielded = false;
      let eventCount = 0;

      for await (const event of events) {
        eventCount++;
        if (options?.invocationId) {
          this.rawArchive.append(options.invocationId, sanitizeRawEvent(event)).catch((err) => {
            log.warn({ catId: this.catId, invocationId: options.invocationId, err }, 'Raw archive write failed');
          });
        }
        if (isCliTimeout(event)) {
          yield {
            type: 'system_info',
            catId: this.catId,
            content: JSON.stringify({
              type: 'timeout_diagnostics',
              silenceDurationMs: event.silenceDurationMs,
              processAlive: event.processAlive,
              lastEventType: event.lastEventType,
              firstEventAt: event.firstEventAt,
              lastEventAt: event.lastEventAt,
              cliSessionId: event.cliSessionId,
              invocationId: event.invocationId,
              rawArchivePath: event.rawArchivePath,
              terminalContext: event.terminalContext,
            }),
            timestamp: Date.now(),
          };
          yield {
            type: 'error',
            catId: this.catId,
            error: `codearts CLI 响应超时 (${Math.round(event.timeoutMs / 1000)}s${event.firstEventAt == null ? ', 未收到首帧' : ''})`,
            metadata: event.cliDiagnostics ? { ...metadata, cliDiagnostics: event.cliDiagnostics } : metadata,
            timestamp: Date.now(),
          };
          errorAlreadyYielded = true;
          continue;
        }
        if (isLivenessWarning(event)) {
          yield {
            type: 'system_info',
            catId: this.catId,
            content: JSON.stringify({ type: 'liveness_warning', ...event }),
            timestamp: Date.now(),
          };
          continue;
        }
        if (isCliError(event)) {
          yield {
            type: 'error',
            catId: this.catId,
            error: formatCliExitError('codearts CLI', event),
            metadata: event.cliDiagnostics ? { ...metadata, cliDiagnostics: event.cliDiagnostics } : metadata,
            timestamp: Date.now(),
          };
          errorAlreadyYielded = true;
          continue;
        }

        const result = transformOpenCodeEvent(event, this.catId);
        if (result === null) continue;
        if (result.type === 'error') errorAlreadyYielded = true;
        if (result.type === 'session_init') {
          if (sessionInitEmitted) continue;
          sessionInitEmitted = true;
          if (result.sessionId) metadata.sessionId = result.sessionId;
        }
        const yieldMetadata = result.metadata?.usage != null ? { ...metadata, usage: result.metadata.usage } : metadata;
        yield { ...result, metadata: yieldMetadata };
      }

      log.info(
        { catId: this.catId, totalEvents: eventCount, sessionInitEmitted, errorAlreadyYielded },
        'CodeArts CLI invocation completed',
      );
      yield { type: 'done', catId: this.catId, metadata, timestamp: Date.now() };
    } catch (err) {
      yield {
        type: 'error',
        catId: this.catId,
        error: err instanceof Error ? err.message : String(err),
        metadata,
        timestamp: Date.now(),
      };
      yield { type: 'done', catId: this.catId, metadata, timestamp: Date.now() };
    } finally {
      runtimeConfig?.cleanup();
    }
  }
}
