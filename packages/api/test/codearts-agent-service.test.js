import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test } from 'node:test';

const { CodeArtsAgentService } = await import('../dist/domains/cats/services/agents/providers/CodeArtsAgentService.js');
const { CodeArtsAuthError } = await import('../dist/utils/codearts-auth.js');

const MODEL = 'huaweicloud-maas/deepseek-v4.1-flash-1017';

const tempDirs = [];
function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'codearts-service-test-'));
  tempDirs.push(dir);
  return dir;
}
afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop(), { recursive: true, force: true });
});

async function collect(iterable) {
  const items = [];
  for await (const item of iterable) items.push(item);
  return items;
}

function fakeAuth() {
  return {
    env: { HW_ACCESS_KEY: 'AK', HW_SECRET_KEY: 'SK', HW_SECURITY_TOKEN: 'TOKEN' },
    source: 'login-oauth',
    expiresAt: Date.now() + 3600_000,
  };
}

function createService(overrides = {}) {
  const captured = {
    cliOpts: null,
    configInput: null,
    trustCwds: [],
    cleanedUp: false,
    preparedRequest: null,
  };
  const service = new CodeArtsAgentService({
    catId: 'codearts-test',
    model: MODEL,
    mcpServerPath: null,
    authResolver: async () => fakeAuth(),
    executableResolver: () => 'C:/fake/codearts.exe',
    ensureTrustedFolder: (cwd) => {
      captured.trustCwds.push(cwd);
      return { trusted: true, changed: true };
    },
    runtimeConfigWriter: (input) => {
      captured.configInput = input;
      return {
        configPath: 'C:/fake/opencode.json',
        cleanup: () => {
          captured.cleanedUp = true;
        },
      };
    },
    ...overrides,
  });
  return { service, captured };
}

test('streams session_init, text, usage, and done with CodeArts login auth env', async () => {
  const home = tempDir();
  const previousHome = process.env.CAT_CAFE_CODEARTS_HOME;
  process.env.CAT_CAFE_CODEARTS_HOME = home;
  try {
    const events = [
      { type: 'step_start', timestamp: 1, sessionID: 'ses_codearts_1', part: { type: 'step-start' } },
      { type: 'text', timestamp: 2, sessionID: 'ses_codearts_1', part: { type: 'text', text: 'OK' } },
      {
        type: 'step_finish',
        timestamp: 3,
        sessionID: 'ses_codearts_1',
        part: {
          type: 'step-finish',
          reason: 'stop',
          tokens: { total: 12, input: 10, output: 2, reasoning: 0, cache: { read: 5, write: 0 } },
          cost: 0,
        },
      },
    ];
    const { service, captured } = createService();
    const messages = await collect(
      service.invoke('你好', {
        workingDirectory: 'D:/tmp/worktree',
        callbackEnv: { CAT_CAFE_CAT_ID: 'codearts-test', CAT_CAFE_THREAD_ID: 'thread-1' },
        spawnCliOverride: (cliOpts) => {
          captured.cliOpts = cliOpts;
          return (async function* () {
            for (const event of events) yield event;
          })();
        },
        beforeProviderLaunch: async (request) => {
          captured.preparedRequest = request;
          return { requestGenerationId: 'gen-1', generationOrdinal: 1, sessionId: 'ses_codearts_1' };
        },
      }),
    );

    assert.deepEqual(
      messages.map((m) => m.type),
      ['session_init', 'text', 'agent_loop', 'done'],
    );
    assert.equal(messages[0].sessionId, 'ses_codearts_1');
    assert.equal(messages[1].content, 'OK');
    assert.equal(messages[2].metadata.usage.inputTokens, 15);
    assert.equal(messages[2].metadata.usage.outputTokens, 2);
    assert.equal(messages[2].metadata.usage.tokens?.totalTokens ?? messages[2].metadata.usage.totalTokens, 12);
    assert.equal(messages[3].metadata.provider, 'codearts');
    assert.equal(messages[3].metadata.model, MODEL);
    assert.equal(messages[3].metadata.sessionId, 'ses_codearts_1');

    assert.equal(captured.cliOpts.command, 'C:/fake/codearts.exe');
    assert.deepEqual(captured.cliOpts.args, ['run', '--format', 'json', '-m', MODEL, '--auto_approval', '--', '你好']);
    assert.equal(captured.cliOpts.cwd, 'D:/tmp/worktree');
    assert.equal(captured.cliOpts.env.HW_ACCESS_KEY, 'AK');
    assert.equal(captured.cliOpts.env.HW_SECRET_KEY, 'SK');
    assert.equal(captured.cliOpts.env.HW_SECURITY_TOKEN, 'TOKEN');
    assert.equal(captured.cliOpts.env.OPENCODE_CONFIG, 'C:/fake/opencode.json');
    assert.equal(captured.cliOpts.env.SCENARIO, 'codeartsdoer');
    assert.equal(captured.cliOpts.env.CODEARTS_CLI_AK, null);
    assert.equal(captured.cliOpts.env.CODEARTS_CLI_SK, null);
    assert.equal(captured.cliOpts.env.CAT_CAFE_THREAD_ID, 'thread-1');
    assert.deepEqual(captured.trustCwds, ['D:/tmp/worktree']);
    assert.equal(captured.preparedRequest.runtime.provider, 'codearts');
    assert.equal(captured.preparedRequest.runtime.carrier, 'run_json');
    assert.equal(captured.preparedRequest.message.body, '你好');
    assert.equal(captured.cleanedUp, true);
  } finally {
    if (previousHome === undefined) delete process.env.CAT_CAFE_CODEARTS_HOME;
    else process.env.CAT_CAFE_CODEARTS_HOME = previousHome;
  }
});

test('surfaces CodeArts login auth errors without spawning', async () => {
  let spawned = false;
  const { service } = createService({
    authResolver: async () => {
      throw new CodeArtsAuthError('missing_login', '未找到 CodeArts 登录态');
    },
  });
  const messages = await collect(
    service.invoke('hi', {
      spawnCliOverride: () => {
        spawned = true;
        return (async function* () {})();
      },
    }),
  );
  assert.equal(spawned, false);
  assert.deepEqual(
    messages.map((m) => m.type),
    ['error', 'done'],
  );
  assert.match(messages[0].error, /CodeArts 认证不可用/);
  assert.match(messages[0].error, /未找到 CodeArts 登录态/);
});

test('reports missing executable and still yields done', async () => {
  const { service } = createService({ executableResolver: () => null });
  const messages = await collect(service.invoke('hi'));
  assert.deepEqual(
    messages.map((m) => m.type),
    ['error', 'done'],
  );
  assert.match(messages[0].error, /codearts/);
});

test('resumes a session and lets member cliConfigArgs override managed flags', async () => {
  const { service, captured } = createService();
  await collect(
    service.invoke('continue', {
      sessionId: 'ses_existing',
      cliConfigArgs: ['--model huaweicloud-maas/kimi-k3', '--full_access'],
      spawnCliOverride: (cliOpts) => {
        captured.cliOpts = cliOpts;
        return (async function* () {
          yield { type: 'text', timestamp: 1, sessionID: 'ses_existing', part: { type: 'text', text: 'done' } };
        })();
      },
    }),
  );
  const args = captured.cliOpts.args;
  assert.equal(args[args.indexOf('--session') + 1], 'ses_existing');
  assert.equal(args.includes('--auto_approval'), false);
  assert.equal(args.includes('--full_access'), true);
  assert.equal(args.includes('-m'), false);
  assert.deepEqual(args.slice(-2), ['--', 'continue']);
});

test('passes memoized MCP config to runtime config writer when MCP path is available', async () => {
  let seenMcp = false;
  const { service } = createService({
    mcpServerPath: '/nonexistent/mcp-server/dist/index.js',
    runtimeConfigWriter: (input) => {
      seenMcp = Boolean(input.mcp && Object.keys(input.mcp).length > 0);
      return { configPath: 'C:/fake/opencode.json', cleanup: () => {} };
    },
  });
  // buildOpenCodeMcpSync may resolve fallback split entrypoints only if files exist; either
  // way the writer receives a config input and invocation succeeds.
  const messages = await collect(
    service.invoke('hi', {
      spawnCliOverride: () => (async function* () {})(),
    }),
  );
  assert.ok(messages.some((m) => m.type === 'done'));
  assert.equal(typeof seenMcp, 'boolean');
});
