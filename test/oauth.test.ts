import { describe, expect, it } from 'vitest';
import { configFromEnv } from '../src/core/config';
import { KvValueStore, UpstashValueStore } from '../src/core/kv-value';
import type { KvBinding } from '../src/core/kv-store';
import type { App } from '../src/core/app';
import { CLAUDE_SECRET, rpc, testApp } from './helpers';

const OWNER = 'owner-password-for-tests';
const BASE = 'https://mcp.example';
const REDIRECT = 'https://claude.ai/api/mcp/auth_callback';
const VERIFIER = 'a'.repeat(20) + '-._~' + 'b'.repeat(30);

function oauthApp(env: Record<string, string> = {}) {
  return testApp({ env: { OAUTH_OWNER_PASSWORD: OWNER, ...env } });
}

async function get(app: App, path: string, headers: Record<string, string> = {}) {
  return app.fetch(new Request(`${BASE}${path}`, { headers }));
}

async function postForm(app: App, path: string, form: Record<string, string>, headers: Record<string, string> = {}) {
  return app.fetch(
    new Request(`${BASE}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers },
      body: new URLSearchParams(form).toString(),
    }),
  );
}

async function registerClient(app: App, body: Record<string, unknown> = {}) {
  const response = await app.fetch(
    new Request(`${BASE}/oauth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        client_name: 'Claude',
        redirect_uris: [REDIRECT],
        token_endpoint_auth_method: 'none',
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        ...body,
      }),
    }),
  );
  return { status: response.status, body: (await response.json()) as Record<string, string> };
}

async function challenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  let binary = '';
  for (const byte of new Uint8Array(digest)) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function authorizeParams(clientId: string, extra: Record<string, string> = {}) {
  return {
    response_type: 'code',
    client_id: clientId,
    redirect_uri: REDIRECT,
    code_challenge: await challenge(VERIFIER),
    code_challenge_method: 'S256',
    state: 'state-123',
    scope: 'mcp',
    resource: `${BASE}/api/mcp`,
    ...extra,
  };
}

async function approve(app: App, clientId: string, password = OWNER) {
  return postForm(app, '/oauth/authorize', { ...(await authorizeParams(clientId)), password, action: 'approve' }, { origin: BASE });
}

async function fullFlow(app: App) {
  const client = await registerClient(app);
  const approved = await approve(app, client.body.client_id ?? '');
  const location = new URL(approved.headers.get('location') ?? '');
  const tokenResponse = await postForm(app, '/oauth/token', {
    grant_type: 'authorization_code',
    code: location.searchParams.get('code') ?? '',
    redirect_uri: REDIRECT,
    code_verifier: VERIFIER,
    client_id: client.body.client_id ?? '',
    resource: `${BASE}/api/mcp`,
  });
  const tokens = (await tokenResponse.json()) as Record<string, string>;
  return { client, approved, location, tokenResponse, tokens };
}

describe('OAuth off (default)', () => {
  it('keeps the OAuth paths closed and the old 401 header', async () => {
    const { app } = testApp();
    expect((await get(app, '/.well-known/oauth-protected-resource')).status).toBe(404);
    expect((await get(app, '/.well-known/oauth-authorization-server')).status).toBe(404);
    expect((await postForm(app, '/oauth/token', { grant_type: 'refresh_token' })).status).toBe(404);
    const denied = await rpc(app, 'tools/list', {}, 'not-a-key');
    expect(denied.status).toBe(401);
    const root = (await (await get(app, '/')).json()) as Record<string, unknown>;
    expect(root.oauth).toBeUndefined();
  });

  it('rejects a short owner password', () => {
    expect(() => configFromEnv({ OAUTH_OWNER_PASSWORD: 'short' })).toThrow(/at least 16/);
  });
});

describe('OAuth on', () => {
  it('publishes discovery metadata and points 401s at it', async () => {
    const { app } = oauthApp();
    const resource = (await (await get(app, '/.well-known/oauth-protected-resource/api/mcp')).json()) as Record<string, unknown>;
    expect(resource.resource).toBe(`${BASE}/api/mcp`);
    expect(resource.authorization_servers).toEqual([BASE]);

    const server = (await (await get(app, '/.well-known/oauth-authorization-server')).json()) as Record<string, unknown>;
    expect(server.issuer).toBe(BASE);
    expect(server.token_endpoint).toBe(`${BASE}/oauth/token`);
    expect(server.registration_endpoint).toBe(`${BASE}/oauth/register`);
    expect(server.code_challenge_methods_supported).toEqual(['S256']);

    const denied = await rpc(app, 'tools/list', {}, 'not-a-key');
    expect(denied.status).toBe(401);
  });

  it('adds resource_metadata to the 401 challenge', async () => {
    const { app } = oauthApp();
    const response = await app.fetch(new Request(`${BASE}/api/mcp`, { method: 'POST' }));
    expect(response.status).toBe(401);
    expect(response.headers.get('www-authenticate')).toContain(
      `resource_metadata="${BASE}/.well-known/oauth-protected-resource/api/mcp"`,
    );
  });

  it('still accepts the MCP_API_KEY bearer', async () => {
    const { app } = oauthApp();
    const response = await rpc(app, 'tools/list', {}, CLAUDE_SECRET);
    expect(response.status).toBe(200);
  });

  it('runs register, approve, token, and an MCP call', async () => {
    const { app, logs } = oauthApp();
    const flow = await fullFlow(app);
    expect(flow.client.status).toBe(201);
    expect(flow.client.body.client_secret).toBeUndefined();
    expect(flow.approved.status).toBe(302);
    expect(flow.location.origin + flow.location.pathname).toBe(REDIRECT);
    expect(flow.location.searchParams.get('state')).toBe('state-123');
    expect(flow.location.searchParams.get('iss')).toBe(BASE);
    expect(flow.tokenResponse.status).toBe(200);
    expect(flow.tokens.token_type).toBe('Bearer');

    const listed = await rpc(app, 'tools/list', {}, flow.tokens.access_token);
    expect(listed.status).toBe(200);
    expect(listed.rpc.result?.tools?.map((tool) => tool.name).sort()).toEqual(['ask_bot', 'get_reply', 'ping']);

    const joined = logs.join('\n');
    expect(joined).not.toContain(OWNER);
    expect(joined).not.toContain(flow.tokens.access_token);
  });

  it('shows the approve page with the client name escaped', async () => {
    const { app } = oauthApp();
    const client = await registerClient(app, { client_name: '<script>x</script>' });
    const query = new URLSearchParams(await authorizeParams(client.body.client_id ?? ''));
    const response = await get(app, `/oauth/authorize?${query}`);
    const html = await response.text();
    expect(response.status).toBe(200);
    expect(response.headers.get('x-frame-options')).toBe('DENY');
    expect(html).toContain('&lt;script&gt;x&lt;/script&gt;');
    expect(html).not.toContain('<script>');
    expect(html).toContain('claude.ai');
  });

  it('lets the approve form redirect back to the client (CSP form-action)', async () => {
    const { app } = oauthApp();
    const client = await registerClient(app);
    const query = new URLSearchParams(await authorizeParams(client.body.client_id ?? ''));
    const response = await get(app, `/oauth/authorize?${query}`);
    const csp = response.headers.get('content-security-policy') ?? '';
    const formAction = /form-action ([^;]+)/.exec(csp)?.[1] ?? '';
    expect(formAction.split(' ')).toEqual(["'self'", 'https://claude.ai']);

    const wrong = await approve(app, client.body.client_id ?? '', 'wrong-password');
    expect(wrong.headers.get('content-security-policy')).toContain("form-action 'self' https://claude.ai;");
  });

  it('refuses a wrong owner password and locks after repeated failures', async () => {
    const { app } = oauthApp();
    const client = await registerClient(app);
    const clientId = client.body.client_id ?? '';
    const wrong = await approve(app, clientId, 'wrong-password');
    expect(wrong.status).toBe(401);
    expect(wrong.headers.get('location')).toBeNull();
    for (let index = 0; index < 9; index += 1) await approve(app, clientId, 'wrong-password');
    const locked = await approve(app, clientId);
    expect(locked.status).toBe(429);
  });

  it('sends a deny back to the client as access_denied', async () => {
    const { app } = oauthApp();
    const client = await registerClient(app);
    const response = await postForm(
      app,
      '/oauth/authorize',
      { ...(await authorizeParams(client.body.client_id ?? '')), action: 'deny' },
      { origin: BASE },
    );
    const location = new URL(response.headers.get('location') ?? '');
    expect(location.searchParams.get('error')).toBe('access_denied');
  });

  it('does not redirect to an unregistered redirect_uri', async () => {
    const { app } = oauthApp();
    const client = await registerClient(app);
    const query = new URLSearchParams(
      await authorizeParams(client.body.client_id ?? '', { redirect_uri: 'https://evil.example/cb' }),
    );
    const response = await get(app, `/oauth/authorize?${query}`);
    expect(response.status).toBe(400);
    expect(response.headers.get('location')).toBeNull();
  });

  it('requires PKCE S256', async () => {
    const { app } = oauthApp();
    const client = await registerClient(app);
    const query = new URLSearchParams(
      await authorizeParams(client.body.client_id ?? '', { code_challenge_method: 'plain' }),
    );
    const response = await get(app, `/oauth/authorize?${query}`);
    const location = new URL(response.headers.get('location') ?? '');
    expect(location.searchParams.get('error')).toBe('invalid_request');
  });

  it('refuses a cross-site form post', async () => {
    const { app } = oauthApp();
    const client = await registerClient(app);
    const response = await postForm(
      app,
      '/oauth/authorize',
      { ...(await authorizeParams(client.body.client_id ?? '')), password: OWNER, action: 'approve' },
      { origin: 'https://evil.example' },
    );
    expect(response.status).toBe(403);
  });

  it('rejects a bad verifier and a reused code', async () => {
    const { app } = oauthApp();
    const client = await registerClient(app);
    const clientId = client.body.client_id ?? '';
    const approved = await approve(app, clientId);
    const code = new URL(approved.headers.get('location') ?? '').searchParams.get('code') ?? '';
    const bad = await postForm(app, '/oauth/token', {
      grant_type: 'authorization_code',
      code,
      redirect_uri: REDIRECT,
      code_verifier: 'c'.repeat(50),
      client_id: clientId,
    });
    expect(bad.status).toBe(400);
    const reused = await postForm(app, '/oauth/token', {
      grant_type: 'authorization_code',
      code,
      redirect_uri: REDIRECT,
      code_verifier: VERIFIER,
      client_id: clientId,
    });
    expect(((await reused.json()) as Record<string, string>).error).toBe('invalid_grant');
  });

  it('rotates refresh tokens', async () => {
    const { app } = oauthApp();
    const flow = await fullFlow(app);
    const clientId = flow.client.body.client_id ?? '';
    const refreshed = await postForm(app, '/oauth/token', {
      grant_type: 'refresh_token',
      refresh_token: flow.tokens.refresh_token ?? '',
      client_id: clientId,
    });
    expect(refreshed.status).toBe(200);
    const next = (await refreshed.json()) as Record<string, string>;
    expect(next.access_token).not.toBe(flow.tokens.access_token);
    expect((await rpc(app, 'tools/list', {}, next.access_token)).status).toBe(200);

    const again = await postForm(app, '/oauth/token', {
      grant_type: 'refresh_token',
      refresh_token: flow.tokens.refresh_token ?? '',
      client_id: clientId,
    });
    expect(again.status).toBe(400);
  });

  it('authenticates confidential clients with client_secret_basic', async () => {
    const { app } = oauthApp();
    const client = await registerClient(app, { token_endpoint_auth_method: 'client_secret_basic' });
    const clientId = client.body.client_id ?? '';
    const secret = client.body.client_secret ?? '';
    expect(secret.length).toBeGreaterThan(20);
    const approved = await approve(app, clientId);
    const code = new URL(approved.headers.get('location') ?? '').searchParams.get('code') ?? '';
    const form = { grant_type: 'authorization_code', code, redirect_uri: REDIRECT, code_verifier: VERIFIER };

    const noSecret = await postForm(app, '/oauth/token', { ...form, client_id: clientId });
    expect(noSecret.status).toBe(401);

    const basic = `Basic ${btoa(`${clientId}:${secret}`)}`;
    const approvedAgain = await approve(app, clientId);
    const code2 = new URL(approvedAgain.headers.get('location') ?? '').searchParams.get('code') ?? '';
    const ok = await postForm(app, '/oauth/token', { ...form, code: code2 }, { authorization: basic });
    expect(ok.status).toBe(200);
  });

  it('rejects non-https redirect URIs at registration', async () => {
    const { app } = oauthApp();
    expect((await registerClient(app, { redirect_uris: ['http://evil.example/cb'] })).status).toBe(400);
    expect((await registerClient(app, { redirect_uris: ['http://localhost:3334/cb'] })).status).toBe(201);
  });

  it('expires access tokens', async () => {
    let now = 1_000_000;
    const { app } = testApp({ env: { OAUTH_OWNER_PASSWORD: OWNER }, now: () => now });
    const flow = await fullFlow(app);
    expect((await rpc(app, 'tools/list', {}, flow.tokens.access_token)).status).toBe(200);
    now += 61 * 60 * 1000;
    expect((await rpc(app, 'tools/list', {}, flow.tokens.access_token)).status).toBe(401);
  });
});

describe('OAuth value stores', () => {
  it('KV: prefixes keys, keeps a 60 second minimum TTL, and deletes on take', async () => {
    const values = new Map<string, string>();
    const ttls = new Map<string, number | undefined>();
    const kv: KvBinding = {
      async get(key) {
        return values.get(key) ?? null;
      },
      async put(key, value, options) {
        values.set(key, value);
        ttls.set(key, options?.expirationTtl);
      },
      async delete(key) {
        values.delete(key);
      },
    };
    const store = new KvValueStore(kv);
    await store.put('code:x', 'v', 5);
    expect(ttls.get('oauth:code:x')).toBe(60);
    expect(await store.take('code:x')).toBe('v');
    expect(await store.get('code:x')).toBeNull();
  });

  it('Upstash: uses SET EX and GETDEL', async () => {
    const commands: string[][] = [];
    const saved = new Map<string, string>();
    const fetchImpl: typeof fetch = async (_input, init) => {
      const command = JSON.parse(String(init?.body)) as string[];
      commands.push(command);
      const [op, key = '', value = ''] = command;
      if (op === 'SET') {
        saved.set(key, value);
        return Response.json({ result: 'OK' });
      }
      if (op === 'GETDEL') {
        const current = saved.get(key) ?? null;
        saved.delete(key);
        return Response.json({ result: current });
      }
      if (op === 'GET') return Response.json({ result: saved.get(key) ?? null });
      return Response.json({ result: 0 });
    };
    const store = new UpstashValueStore('https://redis.example', 't', fetchImpl);
    await store.put('rt:x', 'v', 120);
    expect(commands[0]).toEqual(['SET', 'grok-bot-mcp:oauth:rt:x', 'v', 'EX', '120']);
    expect(await store.take('rt:x')).toBe('v');
    expect(await store.take('rt:x')).toBeNull();
  });
});
