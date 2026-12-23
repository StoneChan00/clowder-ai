/**
 * CodeArts (码道) login credential resolution.
 *
 * The CodeArts TUI logs in through an OAuth device flow and stores the
 * resulting temporary AK/SK/security-token bundle in
 * `~/.codeartsdoer/cli-data/auth.json` (DPAPI-encrypted on Windows).
 * The CLI subcommands (`codearts run`) refuse to start unless
 * CODEARTS_CLI_AK/SK or HW_ACCESS_KEY/SECRET_KEY/SECURITY_TOKEN are present
 * in the environment. This module reuses the existing CodeArts login state so
 * Clowder members do not need a separately issued AK/SK.
 */

import { spawn } from 'node:child_process';
import { createPrivateKey, type JsonWebKey, randomBytes, sign } from 'node:crypto';
import { chmodSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { resolveCodeArtsPaths } from './codearts-paths.js';

const STORAGE_PROVIDER = 'inferhub-provider';
const TOKEN_URL = 'https://sts.cn-north-4.myhuaweicloud.com/v1/oauth2/tokens';
const OAUTH_CLIENT_ID = 'CodeArts_Tui';
const EXPIRY_SKEW_MS = 120_000;
const POWERSHELL_TIMEOUT_MS = 20_000;

export type CodeArtsAuthSource = 'env-aksk' | 'env-hw' | 'login-oauth' | 'login-refreshed';

export interface ResolvedCodeArtsAuth {
  env: Record<string, string>;
  source: CodeArtsAuthSource;
  expiresAt?: number;
}

export interface CodeArtsAuthDeps {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  now?: () => number;
  fetchFn?: typeof fetch;
  decryptBlob?: (encoded: string) => Promise<string>;
  encryptBlob?: (text: string) => Promise<string>;
}

export class CodeArtsAuthError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'CodeArtsAuthError';
    this.code = code;
  }
}

interface StoredAccess {
  access_key_id?: string;
  secret_access_key?: string;
  security_token?: string;
  expiration?: string;
  dpop_key_pair?: {
    privateKeyJwk?: JsonWebKey;
    publicKeyJwk?: JsonWebKey;
  };
  [key: string]: unknown;
}

interface AuthStoreProvider {
  type?: string;
  access?: string;
  refresh?: string;
  expires?: number;
  accountId?: string;
  enterpriseUrl?: string;
  [key: string]: unknown;
}

interface LoginCacheEntry {
  mtimeMs: number;
  expiresAt: number;
  resolved: ResolvedCodeArtsAuth;
}

const loginCache = new Map<string, LoginCacheEntry>();
const refreshInFlight = new Map<string, Promise<ResolvedCodeArtsAuth>>();

/** Test seam: drop cached login credentials. */
export function resetCodeArtsAuthCache(): void {
  loginCache.clear();
  refreshInFlight.clear();
}

const DPAPI_UNPROTECT_SCRIPT = [
  'Add-Type -AssemblyName System.Security',
  '$in = [Console]::In.ReadToEnd().Trim()',
  '$bytes = [Convert]::FromBase64String($in)',
  '$raw = [System.Security.Cryptography.ProtectedData]::Unprotect($bytes, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)',
  '[Console]::Out.Write([Convert]::ToBase64String($raw))',
].join('; ');

const DPAPI_PROTECT_SCRIPT = [
  'Add-Type -AssemblyName System.Security',
  '$in = [Console]::In.ReadToEnd().Trim()',
  '$bytes = [Convert]::FromBase64String($in)',
  '$raw = [System.Security.Cryptography.ProtectedData]::Protect($bytes, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)',
  '[Console]::Out.Write([Convert]::ToBase64String($raw))',
].join('; ');

function runPowerShell(script: string, stdin: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new CodeArtsAuthError('decrypt_failed', 'CodeArts 登录凭据解密超时'));
    }, POWERSHELL_TIMEOUT_MS);
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(new CodeArtsAuthError('decrypt_failed', `CodeArts 登录凭据解密失败: ${err.message}`));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) {
        resolve(stdout.trim());
      } else {
        reject(
          new CodeArtsAuthError(
            'decrypt_failed',
            `CodeArts 登录凭据解密失败 (exit ${code}): ${stderr.trim().slice(0, 200)}`,
          ),
        );
      }
    });
    child.stdin.end(stdin);
  });
}

async function defaultDecryptBlob(encoded: string, platform: NodeJS.Platform): Promise<string> {
  if (platform !== 'win32') {
    throw new CodeArtsAuthError(
      'unsupported_platform',
      '当前平台无法解密 CodeArts 登录凭据（仅支持 Windows DPAPI）；请改用 HW_ACCESS_KEY/SECRET_KEY/SECURITY_TOKEN 环境变量',
    );
  }
  const decodedB64 = await runPowerShell(DPAPI_UNPROTECT_SCRIPT, encoded);
  return Buffer.from(decodedB64, 'base64').toString('utf8');
}

async function defaultEncryptBlob(text: string, platform: NodeJS.Platform): Promise<string> {
  if (platform !== 'win32') {
    throw new CodeArtsAuthError('unsupported_platform', '当前平台无法加密 CodeArts 登录凭据（仅支持 Windows DPAPI）');
  }
  return runPowerShell(DPAPI_PROTECT_SCRIPT, Buffer.from(text, 'utf8').toString('base64'));
}

function decodeStoredValue(raw: string, kind: 'access' | 'refresh', deps: CodeArtsAuthDeps): Promise<string> | string {
  const trimmed = raw.trim();
  if (kind === 'access' && trimmed.startsWith('{')) return trimmed;
  if (kind === 'refresh' && trimmed.startsWith('eyJ')) return trimmed;
  const platform = deps.platform ?? process.platform;
  const decrypt = deps.decryptBlob ?? ((value: string) => defaultDecryptBlob(value, platform));
  return decrypt(trimmed);
}

function isValidAccess(
  value: StoredAccess,
): value is Required<Pick<StoredAccess, 'access_key_id' | 'secret_access_key' | 'security_token'>> & StoredAccess {
  return (
    typeof value.access_key_id === 'string' &&
    value.access_key_id.length > 0 &&
    typeof value.secret_access_key === 'string' &&
    value.secret_access_key.length > 0 &&
    typeof value.security_token === 'string' &&
    value.security_token.length > 0
  );
}

function parseExpiresAt(access: StoredAccess, provider: AuthStoreProvider): number {
  if (typeof access.expiration === 'string') {
    const parsed = Date.parse(access.expiration);
    if (Number.isFinite(parsed)) return parsed;
  }
  if (typeof provider.expires === 'number' && Number.isFinite(provider.expires)) return provider.expires;
  return Date.now() + 3_600_000;
}

function base64Url(input: Buffer | string): string {
  const buf = typeof input === 'string' ? Buffer.from(input, 'utf8') : input;
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function buildDpopProof(dpopKeyPair: NonNullable<StoredAccess['dpop_key_pair']>, url: string, nowMs: number): string {
  if (!dpopKeyPair.privateKeyJwk || !dpopKeyPair.publicKeyJwk) {
    throw new CodeArtsAuthError('invalid_login', 'CodeArts 登录凭据缺少 DPoP 密钥，无法续期');
  }
  const header = { alg: 'ES256', typ: 'dpop+jwt', jwk: dpopKeyPair.publicKeyJwk };
  const payload = {
    htm: 'POST',
    htu: url,
    iat: Math.floor(nowMs / 1000),
    jti: randomBytes(16).toString('hex'),
  };
  const signingInput = `${base64Url(JSON.stringify(header))}.${base64Url(JSON.stringify(payload))}`;
  const key = createPrivateKey({ key: dpopKeyPair.privateKeyJwk, format: 'jwk' });
  const signature = sign('sha256', Buffer.from(signingInput, 'utf8'), { key, dsaEncoding: 'ieee-p1363' });
  return `${signingInput}.${base64Url(signature)}`;
}

async function persistRefreshedLogin(
  authPath: string,
  store: Record<string, unknown>,
  provider: AuthStoreProvider,
  access: StoredAccess,
  refreshToken: string,
  expiresAt: number,
  deps: CodeArtsAuthDeps,
  rawAccessWasPlain: boolean,
  rawRefreshWasPlain: boolean,
): Promise<void> {
  const platform = deps.platform ?? process.platform;
  const encrypt = deps.encryptBlob ?? ((value: string) => defaultEncryptBlob(value, platform));
  const newAccess = { ...access, expiration: new Date(expiresAt).toISOString() };
  const accessWritten = rawAccessWasPlain ? JSON.stringify(newAccess) : await encrypt(JSON.stringify(newAccess));
  const refreshWritten = rawRefreshWasPlain ? refreshToken : await encrypt(refreshToken);
  const nextStore = {
    ...store,
    [STORAGE_PROVIDER]: {
      ...provider,
      access: accessWritten,
      refresh: refreshWritten,
      expires: expiresAt,
    },
  };
  const tempPath = `${authPath}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(tempPath, `${JSON.stringify(nextStore, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  renameSync(tempPath, authPath);
  try {
    chmodSync(authPath, 0o600);
  } catch {
    /* best-effort on Windows */
  }
}

async function refreshLogin(
  authPath: string,
  store: Record<string, unknown>,
  provider: AuthStoreProvider,
  access: StoredAccess,
  deps: CodeArtsAuthDeps,
): Promise<ResolvedCodeArtsAuth> {
  const now = deps.now ?? Date.now;
  const fetchFn = deps.fetchFn ?? fetch;
  const refreshRaw = provider.refresh;
  if (typeof refreshRaw !== 'string' || refreshRaw.length === 0) {
    throw new CodeArtsAuthError('login_expired', 'CodeArts 登录已过期且缺少 refresh token，请重新运行 codearts 登录');
  }
  if (!access.dpop_key_pair) {
    throw new CodeArtsAuthError('login_expired', 'CodeArts 登录已过期且缺少 DPoP 密钥，请重新运行 codearts 登录');
  }
  const refreshToken = String(await decodeStoredValue(refreshRaw, 'refresh', deps));
  const dpop = buildDpopProof(access.dpop_key_pair, TOKEN_URL, now());
  const body = new URLSearchParams({
    client_id: OAUTH_CLIENT_ID,
    refresh_token: refreshToken,
    grant_type: 'refresh_token',
  });
  let response: Response;
  try {
    response = await fetchFn(TOKEN_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
        DPoP: dpop,
        'x-agent-user-account': provider.accountId ?? '',
      },
      body: body.toString(),
    });
  } catch (err) {
    throw new CodeArtsAuthError(
      'refresh_failed',
      `CodeArts 登录续期请求失败: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (!response.ok) {
    if (response.status === 400 || response.status === 401 || response.status === 403) {
      throw new CodeArtsAuthError('login_expired', 'CodeArts 登录已失效，请重新运行 codearts 登录');
    }
    throw new CodeArtsAuthError('refresh_failed', `CodeArts 登录续期失败 (HTTP ${response.status})`);
  }
  const payload = (await response.json()) as {
    credentials?: StoredAccess;
    refresh_token?: string;
  };
  const credentials = payload.credentials;
  if (!credentials || !isValidAccess(credentials)) {
    throw new CodeArtsAuthError('refresh_failed', 'CodeArts 登录续期返回的凭据不完整');
  }
  const nextRefresh =
    typeof payload.refresh_token === 'string' && payload.refresh_token ? payload.refresh_token : refreshToken;
  const expiresAt = parseExpiresAt(credentials, provider);
  const nextAccess: StoredAccess = { ...credentials, dpop_key_pair: access.dpop_key_pair };

  await persistRefreshedLogin(
    authPath,
    store,
    provider,
    nextAccess,
    nextRefresh,
    expiresAt,
    deps,
    rawAccessWasPlain(provider),
    rawRefreshWasPlain(provider),
  );
  loginCache.delete(authPath);

  return {
    env: {
      HW_ACCESS_KEY: credentials.access_key_id,
      HW_SECRET_KEY: credentials.secret_access_key,
      HW_SECURITY_TOKEN: credentials.security_token,
    },
    source: 'login-refreshed',
    expiresAt,
  };
}

function rawAccessWasPlain(provider: AuthStoreProvider): boolean {
  return typeof provider.access === 'string' && provider.access.trim().startsWith('{');
}

function rawRefreshWasPlain(provider: AuthStoreProvider): boolean {
  return typeof provider.refresh === 'string' && provider.refresh.trim().startsWith('eyJ');
}

/**
 * Resolve credentials for a CodeArts CLI child process.
 * Priority: explicit CODEARTS_CLI_AK/SK env → HW_* env → CodeArts OAuth login state.
 */
export async function resolveCodeArtsAuthEnv(deps: CodeArtsAuthDeps = {}): Promise<ResolvedCodeArtsAuth> {
  const env = deps.env ?? process.env;
  const now = deps.now ?? Date.now;
  const ak = env.CODEARTS_CLI_AK?.trim();
  const sk = env.CODEARTS_CLI_SK?.trim();
  if (ak && sk) {
    return { env: { CODEARTS_CLI_AK: ak, CODEARTS_CLI_SK: sk }, source: 'env-aksk' };
  }
  const hwAk = env.HW_ACCESS_KEY?.trim();
  const hwSk = env.HW_SECRET_KEY?.trim();
  const hwToken = env.HW_SECURITY_TOKEN?.trim();
  if (hwAk && hwSk && hwToken) {
    return {
      env: { HW_ACCESS_KEY: hwAk, HW_SECRET_KEY: hwSk, HW_SECURITY_TOKEN: hwToken },
      source: 'env-hw',
    };
  }

  const authPath = resolveCodeArtsPaths(env).authPath;
  let stat: ReturnType<typeof statSync>;
  try {
    stat = statSync(authPath);
  } catch {
    throw new CodeArtsAuthError(
      'missing_login',
      '未找到 CodeArts 登录态：请先运行 codearts 完成登录，或设置 CODEARTS_CLI_AK/CODEARTS_CLI_SK',
    );
  }
  const cached = loginCache.get(authPath);
  if (cached && cached.mtimeMs === stat.mtimeMs && now() < cached.expiresAt - EXPIRY_SKEW_MS) {
    return cached.resolved;
  }

  let store: Record<string, unknown>;
  try {
    store = JSON.parse(readFileSync(authPath, 'utf8')) as Record<string, unknown>;
  } catch {
    throw new CodeArtsAuthError('invalid_login', `CodeArts 登录态文件无法解析: ${authPath}`);
  }
  const provider = store[STORAGE_PROVIDER] as AuthStoreProvider | undefined;
  if (!provider || provider.type !== 'oauth' || typeof provider.access !== 'string' || !provider.access) {
    throw new CodeArtsAuthError(
      'missing_login',
      'CodeArts 登录态缺失 inferhub-provider OAuth 凭据，请重新运行 codearts 登录',
    );
  }

  let access: StoredAccess;
  try {
    const accessText = await decodeStoredValue(provider.access, 'access', deps);
    access = JSON.parse(accessText) as StoredAccess;
  } catch (err) {
    if (err instanceof CodeArtsAuthError) throw err;
    throw new CodeArtsAuthError('invalid_login', 'CodeArts 登录态 access 凭据无法解析，请重新运行 codearts 登录');
  }
  if (!isValidAccess(access)) {
    throw new CodeArtsAuthError('invalid_login', 'CodeArts 登录态凭据不完整，请重新运行 codearts 登录');
  }

  const expiresAt = parseExpiresAt(access, provider);
  if (now() >= expiresAt - EXPIRY_SKEW_MS) {
    const existing = refreshInFlight.get(authPath);
    if (existing) return existing;
    const pending = refreshLogin(authPath, store, provider, access, deps).finally(() => {
      refreshInFlight.delete(authPath);
    });
    refreshInFlight.set(authPath, pending);
    return pending;
  }

  const resolved: ResolvedCodeArtsAuth = {
    env: {
      HW_ACCESS_KEY: access.access_key_id,
      HW_SECRET_KEY: access.secret_access_key,
      HW_SECURITY_TOKEN: access.security_token,
    },
    source: 'login-oauth',
    expiresAt,
  };
  loginCache.set(authPath, { mtimeMs: stat.mtimeMs, expiresAt, resolved });
  return resolved;
}
