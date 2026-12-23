import { describe, expect, it, vi } from 'vitest';
import { parseJobRecord } from '../src/core/job-record';
import { callTool, postJson, REPLY_SECRET, testApp, toolText, WEBHOOK_KEY, WEBHOOK_URL } from './helpers';

const destinations = [
  ['grok-bot', 'GROK_BOT', WEBHOOK_URL, WEBHOOK_KEY, REPLY_SECRET],
  ['my-engineer', 'MY_ENGINEER', 'https://engineer.example/hook', 'engineer-key', 'engineer-reply'],
  ['operator-dashboard', 'OPERATOR_DASHBOARD', 'https://sns.example/hook', 'sns-key', 'sns-reply'],
  ['knct-ceo', 'KNCT_CEO', 'https://ceo.example/hook', 'ceo-key', 'ceo-reply'],
] as const;
const env = Object.fromEntries(destinations.slice(1).flatMap(([, prefix, url, key, secret]) => [
  [`${prefix}_WEBHOOK_URL`, url], [`${prefix}_WEBHOOK_KEY`, key], [`${prefix}_REPLY_SECRET`, secret],
]));

describe('destination routing', () => {
  it.each(destinations)('routes %s and binds reply authentication', async (bot, _prefix, url, key, secret) => {
    const calls: Array<{ url: string; headers: Headers }> = [];
    const { app, store } = testApp({ env, config: { waitSeconds: 0 }, fetchImpl: async (input, init) => {
      calls.push({ url: String(input), headers: new Headers(init?.headers) });
      return new Response('ok');
    } });
    const asked = await callTool(app, 'ask_bot', { message: 'hello', bot });
    const jobId = String(asked.rpc.result?.structuredContent?.job_id);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(url);
    expect(calls[0]?.headers.get('authorization')).toBe(`Bearer ${key}`);
    expect(calls[0]?.headers.get('x-automation-key')).toBe(key);
    const otherSecret = destinations.find((entry) => entry[4] !== secret)![4];
    const wrong = await postJson(app, '/api/reply', { job_id: jobId, reply: 'wrong' }, { authorization: `Bearer ${otherSecret}` });
    expect(wrong.status).toBe(401);
    expect((await store.get(jobId))?.status).toBe('pending');
    const right = await postJson(app, '/api/reply', { job_id: jobId, reply: 'correct' }, { authorization: `Bearer ${secret}` });
    expect(right.status).toBe(200);
    expect(await store.get(jobId)).toMatchObject({ status: 'done', bot, reply: 'correct' });
  });


  it('rejects another destination credential even for completed jobs and hides missing jobs', async () => {
    const { app, store } = testApp({ env });
    const jobId = '00000000-0000-4000-8000-000000000002';
    await store.create(jobId, { status: 'done', caller: 'claude', createdAt: Date.now(), bot: 'my-engineer' }, 60);
    expect((await postJson(app, '/api/reply', { job_id: jobId, reply: 'wrong' }, { authorization: `Bearer ${REPLY_SECRET}` })).status).toBe(401);
    expect((await postJson(app, '/api/reply', { job_id: '00000000-0000-4000-8000-000000000003', reply: 'missing' }, { authorization: 'Bearer engineer-reply' })).status).toBe(401);
  });

  it('rejects duplicate reply secrets without creating a job or revealing values', async () => {
    const { app, store } = testApp({ env: { ...env, MY_ENGINEER_REPLY_SECRET: REPLY_SECRET } });
    const create = vi.spyOn(store, 'create');
    const result = await callTool(app, 'ask_bot', { message: 'hello', bot: 'my-engineer' });
    expect(toolText(result.rpc)).toBe('server has duplicate reply secrets: REPLY_SECRET, MY_ENGINEER_REPLY_SECRET');
    expect(create).not.toHaveBeenCalled();
    const jobId = '00000000-0000-4000-8000-000000000004';
    await store.create(jobId, { status: 'pending', caller: 'claude', createdAt: Date.now(), bot: 'my-engineer' }, 60);
    expect((await postJson(app, '/api/reply', { job_id: jobId, reply: 'bad' }, { authorization: `Bearer ${REPLY_SECRET}` })).status).toBe(401);
    expect((await store.get(jobId))?.status).toBe('pending');
  });

  it('names the destination in webhook failures', async () => {
    const { app } = testApp({ env, fetchImpl: async () => new Response('', { status: 503 }) });
    const result = await callTool(app, 'ask_bot', { message: 'hello', bot: 'my-engineer' });
    expect(toolText(result.rpc)).toBe('the my-engineer webhook returned HTTP 503 after one attempt');
  });

  it('defaults to grok-bot', async () => {
    let url = '';
    const { app, store } = testApp({ config: { waitSeconds: 0 }, fetchImpl: async (input) => { url = String(input); return new Response('ok'); } });
    const result = await callTool(app, 'ask_bot', { message: 'hello' });
    expect(url).toBe(WEBHOOK_URL);
    expect((await store.get(String(result.rpc.result?.structuredContent?.job_id)))?.bot).toBe('grok-bot');
  });

  it('reports only missing names and never falls back', async () => {
    let calls = 0;
    const { app, store } = testApp({ env: { MY_ENGINEER_WEBHOOK_URL: 'https://engineer.example/hook' }, fetchImpl: async () => { calls++; return new Response('ok'); } });
    const create = vi.spyOn(store, 'create');
    const result = await callTool(app, 'ask_bot', { message: 'hello', bot: 'my-engineer' });
    expect(create).not.toHaveBeenCalled();
    expect(result.rpc.result?.isError).toBe(true);
    expect(toolText(result.rpc)).toBe('server is missing MY_ENGINEER_WEBHOOK_KEY, MY_ENGINEER_REPLY_SECRET');
    expect(calls).toBe(0);
  });

  it('names the destination variable for an invalid URL', async () => {
    const { app } = testApp({ env: { ...env, OPERATOR_DASHBOARD_WEBHOOK_URL: 'invalid' } });
    const result = await callTool(app, 'ask_bot', { message: 'hello', bot: 'operator-dashboard' });
    expect(toolText(result.rpc)).toBe('OPERATOR_DASHBOARD_WEBHOOK_URL must be an http(s) URL');
  });

  it('preserves a destination when deserializing stored jobs', () => {
    const record = { status: 'done', caller: 'claude', createdAt: 1, bot: 'operator-dashboard', reply: 'ok' };
    expect(parseJobRecord(JSON.stringify(record))).toEqual(record);
    expect(parseJobRecord(JSON.stringify({ ...record, bot: 'unknown' }))).toBeNull();
  });

  it('authenticates old jobs with the original reply secret', async () => {
    const { app, store } = testApp({ env });
    const jobId = '00000000-0000-4000-8000-000000000001';
    await store.create(jobId, { status: 'pending', caller: 'claude', createdAt: Date.now() }, 60);
    expect((await postJson(app, '/api/reply', { job_id: jobId, reply: 'wrong' }, { authorization: 'Bearer engineer-reply' })).status).toBe(401);
    expect((await postJson(app, '/api/reply', { job_id: jobId, reply: 'ok' }, { authorization: `Bearer ${REPLY_SECRET}` })).status).toBe(200);
  });
});
