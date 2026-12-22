import { timingSafeEqual } from './auth';
import {
  OAUTH_ACCESS_TTL_SECONDS,
  OAUTH_CLIENT_TTL_SECONDS,
  OAUTH_CODE_TTL_SECONDS,
  OAUTH_FAILURE_WINDOW_SECONDS,
  OAUTH_MAX_BODY_BYTES,
  OAUTH_MAX_FAILURES,
  OAUTH_REFRESH_TTL_SECONDS,
  OAUTH_SCOPE,
} from './constants';
import { json } from './http';
import type { ValueStore } from './kv-value';
import type { AppDeps } from './types';

/**
 * Minimal OAuth 2.1 authorization server for MCP clients that cannot send a fixed
 * header (claude.ai custom connectors). It is off unless OAUTH_OWNER_PASSWORD is set.
 *
 * - Discovery: RFC 9728 protected resource metadata, RFC 8414 server metadata.
 * - Dynamic client registration (RFC 7591).
 * - Authorization code with PKCE S256 only, refresh tokens rotate on use.
 * - The approve page asks for the owner password, so only the owner can let a client in.
 * - Codes and tokens are stored as SHA-256 hashes, never in plain text.
 */

export const MCP_PATH = '/api/mcp';
export const PROTECTED_RESOURCE_PATH = '/.well-known/oauth-protected-resource';
export const AUTH_SERVER_METADATA_PATH = '/.well-known/oauth-authorization-server';
export const AUTHORIZE_PATH = '/oauth/authorize';
export const TOKEN_PATH = '/oauth/token';
export const REGISTER_PATH = '/oauth/register';

const AUTH_METHODS = ['none', 'client_secret_post', 'client_secret_basic'] as const;
type AuthMethod = (typeof AUTH_METHODS)[number];

interface ClientRecord {
  redirectUris: string[];
  authMethod: AuthMethod;
  secretHash?: string;
  name: string;
  createdAt: number;
}

interface CodeRecord {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  resource: string;
  scope: string;
}

interface GrantRecord {
  clientId: string;
  caller: string;
  scope: string;
  resource: string;
}

export function oauthEnabled(deps: AppDeps): deps is AppDeps & { values: ValueStore } {
  return Boolean(deps.config.oauthOwnerPassword && deps.values);
}

export function baseUrlFor(request: Request, deps: AppDeps): string {
  return deps.config.publicBaseUrl ?? new URL(request.url).origin;
}

export function resourceMetadataUrl(base: string): string {
  return `${base}${PROTECTED_RESOURCE_PATH}${MCP_PATH}`;
}

/** Returns a response for OAuth paths, or null when the path is not an OAuth path. */
export async function handleOAuth(request: Request, path: string, deps: AppDeps): Promise<Response | null> {
  if (!isOAuthPath(path)) return null;
  if (!oauthEnabled(deps)) return json({ error: 'not_found' }, 404);
  const base = baseUrlFor(request, deps);

  if (path === PROTECTED_RESOURCE_PATH || path === `${PROTECTED_RESOURCE_PATH}${MCP_PATH}`) {
    if (request.method !== 'GET') return json({ error: 'method_not_allowed' }, 405);
    return json(protectedResourceMetadata(base));
  }
  if (path === AUTH_SERVER_METADATA_PATH || path === `${AUTH_SERVER_METADATA_PATH}${MCP_PATH}`) {
    if (request.method !== 'GET') return json({ error: 'method_not_allowed' }, 405);
    return json(authServerMetadata(base));
  }
  if (path === REGISTER_PATH) {
    if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
    return register(request, deps);
  }
  if (path === AUTHORIZE_PATH) {
    if (request.method === 'GET') return authorizeGet(request, deps, base);
    if (request.method === 'POST') return authorizePost(request, deps, base);
    return json({ error: 'method_not_allowed' }, 405);
  }
  if (path === TOKEN_PATH) {
    if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
    return token(request, deps, base);
  }
  return json({ error: 'not_found' }, 404);
}

function isOAuthPath(path: string): boolean {
  return (
    path === PROTECTED_RESOURCE_PATH ||
    path.startsWith(`${PROTECTED_RESOURCE_PATH}/`) ||
    path === AUTH_SERVER_METADATA_PATH ||
    path.startsWith(`${AUTH_SERVER_METADATA_PATH}/`) ||
    path === '/oauth' ||
    path.startsWith('/oauth/')
  );
}

export function protectedResourceMetadata(base: string): Record<string, unknown> {
  return {
    resource: `${base}${MCP_PATH}`,
    authorization_servers: [base],
    scopes_supported: [OAUTH_SCOPE],
    bearer_methods_supported: ['header'],
    resource_name: 'Grok Bot',
  };
}

export function authServerMetadata(base: string): Record<string, unknown> {
  return {
    issuer: base,
    authorization_endpoint: `${base}${AUTHORIZE_PATH}`,
    token_endpoint: `${base}${TOKEN_PATH}`,
    registration_endpoint: `${base}${REGISTER_PATH}`,
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: [...AUTH_METHODS],
    scopes_supported: [OAUTH_SCOPE],
    authorization_response_iss_parameter_supported: true,
  };
}

/** Looks up an OAuth access token. Returns the caller name, or null. */
export async function callerForAccessToken(tokenValue: string, deps: AppDeps): Promise<string | null> {
  if (!oauthEnabled(deps)) return null;
  const raw = await deps.values.get(`at:${await sha256Hex(tokenValue)}`);
  const grant = parseJson<GrantRecord>(raw);
  if (!grant || typeof grant.caller !== 'string') return null;
  return grant.caller;
}

// Registration (RFC 7591)

async function register(request: Request, deps: AppDeps & { values: ValueStore }): Promise<Response> {
  const body = await readJsonBody(request);
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    return registrationError('invalid_client_metadata', 'body must be a JSON object');
  }
  const input = body as Record<string, unknown>;

  const redirectUris = input.redirect_uris;
  if (!Array.isArray(redirectUris) || redirectUris.length === 0 || redirectUris.length > 10) {
    return registrationError('invalid_redirect_uri', 'redirect_uris must list 1 to 10 URLs');
  }
  for (const uri of redirectUris) {
    if (typeof uri !== 'string' || !isAllowedRedirectUri(uri)) {
      return registrationError('invalid_redirect_uri', 'redirect_uris must be https URLs, or http on localhost');
    }
  }

  const requestedMethod = input.token_endpoint_auth_method ?? 'client_secret_basic';
  if (typeof requestedMethod !== 'string' || !(AUTH_METHODS as readonly string[]).includes(requestedMethod)) {
    return registrationError('invalid_client_metadata', 'unsupported token_endpoint_auth_method');
  }
  const authMethod = requestedMethod as AuthMethod;

  const grantTypes = input.grant_types ?? ['authorization_code'];
  if (
    !Array.isArray(grantTypes) ||
    grantTypes.some((grant) => grant !== 'authorization_code' && grant !== 'refresh_token')
  ) {
    return registrationError('invalid_client_metadata', 'unsupported grant_types');
  }
  const responseTypes = input.response_types ?? ['code'];
  if (!Array.isArray(responseTypes) || responseTypes.some((type) => type !== 'code')) {
    return registrationError('invalid_client_metadata', 'unsupported response_types');
  }

  const name = cleanName(input.client_name);
  const clientId = randomToken(16);
  const now = (deps.now ?? Date.now)();
  const record: ClientRecord = {
    redirectUris: redirectUris as string[],
    authMethod,
    name,
    createdAt: now,
  };
  let clientSecret: string | undefined;
  if (authMethod !== 'none') {
    clientSecret = randomToken(32);
    record.secretHash = await sha256Hex(clientSecret);
  }
  await deps.values.put(`client:${clientId}`, JSON.stringify(record), OAUTH_CLIENT_TTL_SECONDS);
  deps.log?.('oauth_register', { outcome: authMethod });

  const response: Record<string, unknown> = {
    client_id: clientId,
    client_id_issued_at: Math.floor(now / 1000),
    redirect_uris: record.redirectUris,
    token_endpoint_auth_method: authMethod,
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    client_name: name,
  };
  if (clientSecret) {
    response.client_secret = clientSecret;
    response.client_secret_expires_at = 0;
  }
  return json(response, 201, { pragma: 'no-cache' });
}

function registrationError(error: string, description: string): Response {
  return json({ error, error_description: description }, 400);
}

function isAllowedRedirectUri(raw: string): boolean {
  if (raw.length > 2000) return false;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.hash || url.username || url.password) return false;
  if (url.protocol === 'https:') return true;
  if (url.protocol === 'http:') {
    return url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]';
  }
  return false;
}

function cleanName(value: unknown): string {
  if (typeof value !== 'string') return 'MCP client';
  const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 100);
  return cleaned || 'MCP client';
}

// Authorization endpoint

interface AuthorizeParams {
  responseType: string;
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  codeChallengeMethod: string;
  state: string;
  scope: string;
  resource: string;
}

function readAuthorizeParams(params: URLSearchParams): AuthorizeParams {
  return {
    responseType: params.get('response_type') ?? '',
    clientId: params.get('client_id') ?? '',
    redirectUri: params.get('redirect_uri') ?? '',
    codeChallenge: params.get('code_challenge') ?? '',
    codeChallengeMethod: params.get('code_challenge_method') ?? '',
    state: params.get('state') ?? '',
    scope: params.get('scope') ?? '',
    resource: params.get('resource') ?? '',
  };
}

type Checked =
  | { kind: 'page_error'; message: string }
  | { kind: 'redirect_error'; error: string; description: string }
  | { kind: 'ok'; client: ClientRecord; resource: string; scope: string };

async function checkAuthorize(
  params: AuthorizeParams,
  deps: AppDeps & { values: ValueStore },
  base: string,
): Promise<Checked> {
  // Until client_id and redirect_uri are known good, errors go on the page, not to the redirect URI.
  const client = params.clientId ? await loadClient(params.clientId, deps.values) : null;
  if (!client) return { kind: 'page_error', message: 'This app is not registered with this server.' };
  if (!params.redirectUri || !client.redirectUris.includes(params.redirectUri)) {
    return { kind: 'page_error', message: 'The return address does not match the registered app.' };
  }
  if (params.responseType !== 'code') {
    return { kind: 'redirect_error', error: 'unsupported_response_type', description: 'only code is supported' };
  }
  if (!/^[A-Za-z0-9_-]{43}$/.test(params.codeChallenge) || params.codeChallengeMethod !== 'S256') {
    return { kind: 'redirect_error', error: 'invalid_request', description: 'PKCE with S256 is required' };
  }
  const resource = resolveResource(params.resource, base);
  if (resource === null) {
    return { kind: 'redirect_error', error: 'invalid_target', description: 'unknown resource' };
  }
  const scope = resolveScope(params.scope);
  if (scope === null) return { kind: 'redirect_error', error: 'invalid_scope', description: 'unknown scope' };
  if (params.state.length > 1024) {
    return { kind: 'redirect_error', error: 'invalid_request', description: 'state is too long' };
  }
  return { kind: 'ok', client, resource, scope };
}

async function authorizeGet(request: Request, deps: AppDeps & { values: ValueStore }, base: string): Promise<Response> {
  const params = readAuthorizeParams(new URL(request.url).searchParams);
  const checked = await checkAuthorize(params, deps, base);
  if (checked.kind === 'page_error') return errorPage(checked.message, 400);
  if (checked.kind === 'redirect_error') {
    return redirectWithError(params, checked.error, checked.description, base);
  }
  return approvePage(params, checked.client, undefined, 200);
}

async function authorizePost(request: Request, deps: AppDeps & { values: ValueStore }, base: string): Promise<Response> {
  const origin = request.headers.get('origin');
  if (origin && origin !== 'null' && origin !== new URL(base).origin) {
    return errorPage('This form must be sent from this server.', 403);
  }
  const form = await readFormBody(request);
  if (!form) return errorPage('The form could not be read.', 400);
  const params = readAuthorizeParams(form);
  const checked = await checkAuthorize(params, deps, base);
  if (checked.kind === 'page_error') return errorPage(checked.message, 400);
  if (checked.kind === 'redirect_error') {
    return redirectWithError(params, checked.error, checked.description, base);
  }

  if (form.get('action') === 'deny') {
    deps.log?.('oauth_authorize', { outcome: 'denied' });
    return redirectWithError(params, 'access_denied', 'the owner did not approve', base);
  }

  const now = (deps.now ?? Date.now)();
  const failureKey = `fail:${Math.floor(now / 1000 / OAUTH_FAILURE_WINDOW_SECONDS)}`;
  const failures = Number((await deps.values.get(failureKey)) ?? '0') || 0;
  if (failures >= OAUTH_MAX_FAILURES) {
    deps.log?.('oauth_authorize', { outcome: 'locked' });
    return errorPage('Too many wrong passwords. Wait 15 minutes and try again.', 429);
  }

  const password = form.get('password') ?? '';
  const owner = deps.config.oauthOwnerPassword as string;
  if (!password || !(await timingSafeEqual(password, owner))) {
    await deps.values.put(failureKey, String(failures + 1), OAUTH_FAILURE_WINDOW_SECONDS);
    deps.log?.('oauth_authorize', { outcome: 'wrong_password' });
    return approvePage(params, checked.client, 'The password is not correct.', 401);
  }

  const code = randomToken(32);
  const record: CodeRecord = {
    clientId: params.clientId,
    redirectUri: params.redirectUri,
    codeChallenge: params.codeChallenge,
    resource: checked.resource,
    scope: checked.scope,
  };
  await deps.values.put(`code:${await sha256Hex(code)}`, JSON.stringify(record), OAUTH_CODE_TTL_SECONDS);
  deps.log?.('oauth_authorize', { outcome: 'approved' });

  const location = new URL(params.redirectUri);
  location.searchParams.set('code', code);
  if (params.state) location.searchParams.set('state', params.state);
  location.searchParams.set('iss', base);
  return redirect(location.toString());
}

function redirectWithError(params: AuthorizeParams, error: string, description: string, base: string): Response {
  const location = new URL(params.redirectUri);
  location.searchParams.set('error', error);
  location.searchParams.set('error_description', description);
  if (params.state) location.searchParams.set('state', params.state);
  location.searchParams.set('iss', base);
  return redirect(location.toString());
}

function redirect(location: string): Response {
  return new Response(null, {
    status: 302,
    headers: { location, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' },
  });
}

// Token endpoint

async function token(request: Request, deps: AppDeps & { values: ValueStore }, base: string): Promise<Response> {
  const form = await readFormBody(request);
  if (!form) return tokenError('invalid_request', 'body must be application/x-www-form-urlencoded');

  const auth = await authenticateClient(request, form, deps.values);
  if (auth.kind === 'error') return tokenError('invalid_client', auth.message, 401);
  const { clientId } = auth;

  const grantType = form.get('grant_type');
  if (grantType === 'authorization_code') {
    const code = form.get('code') ?? '';
    const verifier = form.get('code_verifier') ?? '';
    const redirectUri = form.get('redirect_uri') ?? '';
    if (!code) return tokenError('invalid_request', 'code is required');
    const record = parseJson<CodeRecord>(await deps.values.take(`code:${await sha256Hex(code)}`));
    if (!record || record.clientId !== clientId) return tokenError('invalid_grant', 'unknown or used code');
    if (record.redirectUri !== redirectUri) return tokenError('invalid_grant', 'redirect_uri does not match');
    if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return tokenError('invalid_grant', 'invalid code_verifier');
    if ((await s256(verifier)) !== record.codeChallenge) return tokenError('invalid_grant', 'invalid code_verifier');
    const requestedResource = form.get('resource');
    if (requestedResource && resolveResource(requestedResource, base) !== record.resource) {
      return tokenError('invalid_target', 'resource does not match');
    }
    deps.log?.('oauth_token', { outcome: 'authorization_code' });
    return issueTokens(deps.values, { clientId, caller: callerFor(clientId), scope: record.scope, resource: record.resource });
  }

  if (grantType === 'refresh_token') {
    const refresh = form.get('refresh_token') ?? '';
    if (!refresh) return tokenError('invalid_request', 'refresh_token is required');
    const grant = parseJson<GrantRecord>(await deps.values.take(`rt:${await sha256Hex(refresh)}`));
    if (!grant || grant.clientId !== clientId) return tokenError('invalid_grant', 'unknown or used refresh_token');
    deps.log?.('oauth_token', { outcome: 'refresh_token' });
    return issueTokens(deps.values, grant);
  }

  return tokenError('unsupported_grant_type', 'use authorization_code or refresh_token');
}

async function issueTokens(values: ValueStore, grant: GrantRecord): Promise<Response> {
  const accessToken = randomToken(32);
  const refreshToken = randomToken(32);
  const raw = JSON.stringify(grant);
  await values.put(`at:${await sha256Hex(accessToken)}`, raw, OAUTH_ACCESS_TTL_SECONDS);
  await values.put(`rt:${await sha256Hex(refreshToken)}`, raw, OAUTH_REFRESH_TTL_SECONDS);
  return json(
    {
      access_token: accessToken,
      token_type: 'Bearer',
      expires_in: OAUTH_ACCESS_TTL_SECONDS,
      refresh_token: refreshToken,
      scope: grant.scope,
    },
    200,
    { pragma: 'no-cache' },
  );
}

function tokenError(error: string, description: string, status = 400): Response {
  const extra: Record<string, string> = { pragma: 'no-cache' };
  if (status === 401) extra['www-authenticate'] = 'Basic realm="grok-bot-mcp"';
  return json({ error, error_description: description }, status, extra);
}

type ClientAuth = { kind: 'ok'; clientId: string } | { kind: 'error'; message: string };

async function authenticateClient(request: Request, form: URLSearchParams, values: ValueStore): Promise<ClientAuth> {
  let clientId = form.get('client_id') ?? '';
  let secret = form.get('client_secret') ?? '';
  let usedBasic = false;

  const header = request.headers.get('authorization');
  if (header) {
    const match = /^Basic\s+([A-Za-z0-9+/=]+)$/i.exec(header.trim());
    if (!match?.[1]) return { kind: 'error', message: 'unsupported authorization header' };
    let decoded: string;
    try {
      decoded = atob(match[1]);
    } catch {
      return { kind: 'error', message: 'invalid basic credentials' };
    }
    const colon = decoded.indexOf(':');
    if (colon < 0) return { kind: 'error', message: 'invalid basic credentials' };
    const basicId = safeDecode(decoded.slice(0, colon));
    const basicSecret = safeDecode(decoded.slice(colon + 1));
    if (basicId === null || basicSecret === null) return { kind: 'error', message: 'invalid basic credentials' };
    if (clientId && clientId !== basicId) return { kind: 'error', message: 'client_id does not match' };
    clientId = basicId;
    secret = basicSecret;
    usedBasic = true;
  }

  if (!clientId) return { kind: 'error', message: 'client_id is required' };
  const client = await loadClient(clientId, values);
  if (!client) return { kind: 'error', message: 'unknown client' };

  if (client.authMethod === 'none') {
    if (secret) return { kind: 'error', message: 'this client has no secret' };
    return { kind: 'ok', clientId };
  }
  if (client.authMethod === 'client_secret_basic' && !usedBasic && !secret) {
    return { kind: 'error', message: 'client authentication is required' };
  }
  if (!secret || !client.secretHash) return { kind: 'error', message: 'client authentication is required' };
  if (!(await timingSafeEqual(await sha256Hex(secret), client.secretHash))) {
    return { kind: 'error', message: 'invalid client credentials' };
  }
  return { kind: 'ok', clientId };
}

function safeDecode(value: string): string | null {
  try {
    return decodeURIComponent(value.replace(/\+/g, ' '));
  } catch {
    return null;
  }
}

/** The caller name sent to the bot for OAuth clients. Matches the MCP_API_KEY name rules. */
export function callerFor(clientId: string): string {
  return `oauth-${clientId.slice(0, 12)}`;
}

// Helpers

async function loadClient(clientId: string, values: ValueStore): Promise<ClientRecord | null> {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(clientId)) return null;
  const client = parseJson<ClientRecord>(await values.get(`client:${clientId}`));
  if (!client || !Array.isArray(client.redirectUris)) return null;
  return client;
}

function resolveResource(raw: string, base: string): string | null {
  const resource = `${base}${MCP_PATH}`;
  if (!raw) return resource;
  const trimmed = raw.replace(/\/+$/, '');
  if (trimmed === resource || trimmed === base) return resource;
  return null;
}

function resolveScope(raw: string): string | null {
  const scopes = raw.split(' ').filter((scope) => scope.length > 0);
  if (scopes.length === 0) return OAUTH_SCOPE;
  if (scopes.every((scope) => scope === OAUTH_SCOPE)) return OAUTH_SCOPE;
  return null;
}

async function readFormBody(request: Request): Promise<URLSearchParams | null> {
  const type = request.headers.get('content-type')?.toLowerCase() ?? '';
  if (!type.startsWith('application/x-www-form-urlencoded')) return null;
  const text = await readLimitedText(request);
  if (text === null) return null;
  return new URLSearchParams(text);
}

async function readJsonBody(request: Request): Promise<unknown> {
  const type = request.headers.get('content-type')?.toLowerCase() ?? '';
  if (!type.startsWith('application/json')) return null;
  const text = await readLimitedText(request);
  if (text === null) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

async function readLimitedText(request: Request): Promise<string | null> {
  const bytes = await request.arrayBuffer();
  if (bytes.byteLength > OAUTH_MAX_BODY_BYTES) return null;
  return new TextDecoder().decode(bytes);
}

function parseJson<T>(raw: string | null): T | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as T) : null;
  } catch {
    return null;
  }
}

function randomToken(bytes: number): string {
  const buffer = new Uint8Array(bytes);
  crypto.getRandomValues(buffer);
  return base64Url(buffer);
}

function base64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function s256(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return base64Url(new Uint8Array(digest));
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

// Pages

/**
 * Browsers apply CSP form-action to the redirect that follows a form post, so the approve page
 * must also allow the origin of the client's registered redirect URI. With only 'self', the
 * 302 back to the client (for example https://claude.ai/api/mcp/auth_callback) is blocked.
 */
function pageHeaders(redirectOrigin?: string): Record<string, string> {
  const formAction = redirectOrigin ? `'self' ${redirectOrigin}` : "'self'";
  return {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
    'referrer-policy': 'no-referrer',
    'content-security-policy': `default-src 'none'; style-src 'unsafe-inline'; form-action ${formAction}; frame-ancestors 'none'; base-uri 'none'`,
  };
}

function approvePage(params: AuthorizeParams, client: ClientRecord, message: string | undefined, status: number): Response {
  const redirectHost = new URL(params.redirectUri).host;
  const hidden = (
    [
      ['response_type', params.responseType],
      ['client_id', params.clientId],
      ['redirect_uri', params.redirectUri],
      ['code_challenge', params.codeChallenge],
      ['code_challenge_method', params.codeChallengeMethod],
      ['state', params.state],
      ['scope', params.scope],
      ['resource', params.resource],
    ] as const
  )
    .filter(([, value]) => value !== '')
    .map(([name, value]) => `<input type="hidden" name="${name}" value="${escapeHtml(value)}">`)
    .join('\n      ');
  const error = message ? `<p class="error" role="alert">${escapeHtml(message)}</p>` : '';
  const body = `
    <h1>Allow access to Grok Bot?</h1>
    <p><strong>${escapeHtml(client.name)}</strong> wants to use this Grok Bot MCP server.</p>
    <p class="muted">After you approve, you return to <strong>${escapeHtml(redirectHost)}</strong>.</p>
    ${error}
    <form method="post" action="${AUTHORIZE_PATH}">
      ${hidden}
      <label for="password">Owner password</label>
      <input id="password" name="password" type="password" autocomplete="current-password" required autofocus>
      <div class="buttons">
        <button type="submit" name="action" value="approve">Approve</button>
        <button type="submit" name="action" value="deny" formnovalidate class="secondary">Deny</button>
      </div>
    </form>`;
  const redirectOrigin = new URL(params.redirectUri).origin;
  return new Response(page('Allow access', body), { status, headers: pageHeaders(redirectOrigin) });
}

function errorPage(message: string, status: number): Response {
  const body = `<h1>Cannot continue</h1><p>${escapeHtml(message)}</p>`;
  return new Response(page('Cannot continue', body), { status, headers: pageHeaders() });
}

function page(title: string, body: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${escapeHtml(title)}</title>
<style>
  body { font-family: system-ui, sans-serif; max-width: 28rem; margin: 3rem auto; padding: 0 1rem; color: #222; }
  .muted { color: #555; }
  .error { color: #b00020; }
  label { display: block; margin-top: 1rem; }
  input[type=password] { width: 100%; padding: .5rem; font-size: 1rem; box-sizing: border-box; }
  .buttons { display: flex; gap: .5rem; margin-top: 1rem; }
  button { padding: .5rem 1rem; font-size: 1rem; }
  .secondary { background: none; }
</style>
</head>
<body>${body}
</body>
</html>`;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
