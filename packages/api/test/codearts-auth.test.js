import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test } from 'node:test';

const { CodeArtsAuthError, resetCodeArtsAuthCache, resolveCodeArtsAuthEnv } = await import(
  '../dist/utils/codearts-auth.js'
);
const { ensureCodeArtsTrustedFolder, writeCodeArtsRuntimeConfig } = await import('../dist/utils/codearts-runtime.js');

const NOW = Date.parse('2026-01-01T00:00:00Z');
const TOKEN_URL = 'https://sts.cn-north-4.myhuaweicloud.com/v1/oauth2/tokens';

function makeDpopKeyPair() {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  return {
    publicKeyJwk: publicKey.export({ format: 'jwk' }),
    privateKeyJwk: privateKey.export({ format: 'jwk' }),
  };
}

function makeAccess(overrides = {}) {
  return {
    access_key_id: 'AK-ONE',
    secret_access_key: 'SK-ONE',
    security_token: 'TOKEN-ONE',
    expiration: '2026-01-01T01:00:00.000Z',
    dpop_key_pair: makeDpopKeyPair(),
    ...overrides,
  };
}

function writeAuthFile(dir, provider) {
  const authPath = join(dir, 'auth.json');
  writeFileSync(authPath, JSON.stringify({ 'inferhub-provider': provider }, null, 2));
  return authPath;
}

const tempDirs = [];
function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'codearts-auth-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  resetCodeArtsAuthCache();
  while (tempDirs.length > 0) rmSync(tempDirs.pop(), { recursive: true, force: true });
});

test('uses explicit CODEARTS_CLI_AK/SK env before login state', async () => {
  const resolved = await resolveCodeArtsAuthEnv({
    env: { CODEARTS_CLI_AK: 'ENV_AK', CODEARTS_CLI_SK: 'ENV_SK' },
    now: () => NOW,
  });
  assert.equal(resolved.source, 'env-aksk');
  assert.deepEqual(resolved.env, { CODEARTS_CLI_AK: 'ENV_AK', CODEARTS_CLI_SK: 'ENV_SK' });
});

test('uses HW_* temporary credential env before login state', async () => {
  const resolved = await resolveCodeArtsAuthEnv({
    env: { HW_ACCESS_KEY: 'HW_AK', HW_SECRET_KEY: 'HW_SK', HW_SECURITY_TOKEN: 'HW_TOKEN' },
    now: () => NOW,
  });
  assert.equal(resolved.source, 'env-hw');
  assert.deepEqual(resolved.env, {
    HW_ACCESS_KEY: 'HW_AK',
    HW_SECRET_KEY: 'HW_SK',
    HW_SECURITY_TOKEN: 'HW_TOKEN',
  });
});

test('resolves credentials from CodeArts OAuth login state (plain fixture)', async () => {
  const dir = tempDir();
  const access = makeAccess();
  const authPath = writeAuthFile(dir, {
    type: 'oauth',
    access: JSON.stringify(access),
    refresh: 'eyJplain-refresh',
    expires: NOW + 3600_000,
    accountId: 'account-1',
    enterpriseUrl: 'prod',
  });
  const resolved = await resolveCodeArtsAuthEnv({
    env: { CAT_CAFE_CODEARTS_AUTH_PATH: authPath },
    now: () => NOW,
  });
  assert.equal(resolved.source, 'login-oauth');
  assert.deepEqual(resolved.env, {
    HW_ACCESS_KEY: 'AK-ONE',
    HW_SECRET_KEY: 'SK-ONE',
    HW_SECURITY_TOKEN: 'TOKEN-ONE',
  });
  assert.equal(resolved.expiresAt, Date.parse('2026-01-01T01:00:00.000Z'));
});

test('throws missing_login when CodeArts login state is absent', async () => {
  const dir = tempDir();
  await assert.rejects(
    resolveCodeArtsAuthEnv({
      env: { CAT_CAFE_CODEARTS_AUTH_PATH: join(dir, 'missing.json') },
      now: () => NOW,
    }),
    (err) => err instanceof CodeArtsAuthError && err.code === 'missing_login',
  );
});

test('refreshes an expiring OAuth login with DPoP proof and persists rotated credentials', async () => {
  const dir = tempDir();
  const access = makeAccess({ expiration: '2026-01-01T00:01:00.000Z' });
  const authPath = writeAuthFile(dir, {
    type: 'oauth',
    access: JSON.stringify(access),
    refresh: 'eyJplain-refresh',
    expires: NOW + 60_000,
    accountId: 'acct-123',
    enterpriseUrl: 'prod',
  });
  let captured;
  const fetchFn = async (url, init) => {
    captured = { url, init };
    return new Response(
      JSON.stringify({
        credentials: {
          access_key_id: 'AK-NEW',
          secret_access_key: 'SK-NEW',
          security_token: 'TOKEN-NEW',
          expiration: '2026-01-01T02:00:00.000Z',
        },
        refresh_token: 'eyJnew-refresh',
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  };
  const resolved = await resolveCodeArtsAuthEnv({
    env: { CAT_CAFE_CODEARTS_AUTH_PATH: authPath },
    now: () => NOW,
    fetchFn,
  });
  assert.equal(resolved.source, 'login-refreshed');
  assert.deepEqual(resolved.env, {
    HW_ACCESS_KEY: 'AK-NEW',
    HW_SECRET_KEY: 'SK-NEW',
    HW_SECURITY_TOKEN: 'TOKEN-NEW',
  });
  assert.equal(captured.url, TOKEN_URL);
  assert.equal(captured.init.method, 'POST');
  assert.equal(captured.init.headers['x-agent-user-account'], 'acct-123');
  const dpopParts = captured.init.headers.DPoP.split('.');
  assert.equal(dpopParts.length, 3);
  const header = JSON.parse(Buffer.from(dpopParts[0], 'base64url').toString('utf8'));
  const payload = JSON.parse(Buffer.from(dpopParts[1], 'base64url').toString('utf8'));
  assert.equal(header.alg, 'ES256');
  assert.equal(header.typ, 'dpop+jwt');
  assert.equal(payload.htm, 'POST');
  assert.equal(payload.htu, TOKEN_URL);
  assert.match(captured.init.body, /grant_type=refresh_token/);
  assert.match(captured.init.body, /client_id=CodeArts_Tui/);
  assert.match(captured.init.body, /refresh_token=eyJplain-refresh/);

  const stored = JSON.parse(readFileSync(authPath, 'utf8'));
  const provider = stored['inferhub-provider'];
  const storedAccess = JSON.parse(provider.access);
  assert.equal(storedAccess.access_key_id, 'AK-NEW');
  assert.ok(storedAccess.dpop_key_pair);
  assert.equal(provider.refresh, 'eyJnew-refresh');
  assert.equal(provider.expires, Date.parse('2026-01-01T02:00:00.000Z'));
  assert.equal(provider.accountId, 'acct-123');
});

test('throws login_expired when expiring login has no refresh token', async () => {
  const dir = tempDir();
  const authPath = writeAuthFile(dir, {
    type: 'oauth',
    access: JSON.stringify(makeAccess({ expiration: '2026-01-01T00:00:30.000Z' })),
    refresh: '',
    expires: NOW + 30_000,
    enterpriseUrl: 'prod',
  });
  await assert.rejects(
    resolveCodeArtsAuthEnv({
      env: { CAT_CAFE_CODEARTS_AUTH_PATH: authPath },
      now: () => NOW,
    }),
    (err) => err instanceof CodeArtsAuthError && err.code === 'login_expired',
  );
});

test('ensureCodeArtsTrustedFolder registers cwd, preserves other settings, and is idempotent', () => {
  const dir = tempDir();
  const settingsPath = join(dir, 'settings.json');
  const cwd = join(dir, 'workspace');
  writeFileSync(
    settingsPath,
    JSON.stringify({ security: { folderTrust: { enabled: true }, trustedFolders: ['C:\\other'] } }),
  );

  const first = ensureCodeArtsTrustedFolder(cwd, settingsPath);
  assert.equal(first.changed, true);
  const stored = JSON.parse(readFileSync(settingsPath, 'utf8'));
  assert.deepEqual(stored.security.trustedFolders, ['C:\\other', cwd]);
  assert.equal(stored.security.folderTrust.enabled, true);

  const second = ensureCodeArtsTrustedFolder(cwd, settingsPath);
  assert.equal(second.changed, false);
});

test('writeCodeArtsRuntimeConfig writes MCP/instructions and cleans up temp dir', () => {
  const runtime = writeCodeArtsRuntimeConfig({
    mcp: { 'cat-cafe': { type: 'local', command: ['node', 'server.js'] } },
    instructions: ['C:/tmp/instr.md'],
  });
  const config = JSON.parse(readFileSync(runtime.configPath, 'utf8'));
  assert.equal(config.$schema, 'https://opencode.ai/config.json');
  assert.deepEqual(config.mcp['cat-cafe'], { type: 'local', command: ['node', 'server.js'] });
  assert.deepEqual(config.instructions, ['C:/tmp/instr.md']);
  runtime.cleanup();
});
