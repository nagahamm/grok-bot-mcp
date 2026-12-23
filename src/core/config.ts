import {
  DEFAULT_JOB_TTL_SECONDS,
  DEFAULT_MAX_MESSAGE_BYTES,
  DEFAULT_POLL_INTERVAL_MS,
  DEFAULT_WAIT_SECONDS,
  DEFAULT_WEBHOOK_TIMEOUT_MS,
  MIN_KV_TTL_SECONDS,
} from './constants';
import { parseApiKeys } from './auth';
import { BOTS, type AppConfig, type Bot } from './types';

export type EnvMap = Record<string, string | undefined>;

export function configFromEnv(env: EnvMap): AppConfig {
  return {
    bots: {
      'grok-bot': botConfig(env, 'GROK_BOT', 'REPLY_SECRET'),
      'my-engineer': botConfig(env, 'MY_ENGINEER'),
      'operator-dashboard': botConfig(env, 'OPERATOR_DASHBOARD'),
      'knct-ceo': botConfig(env, 'KNCT_CEO'),
    },
    apiKeys: parseApiKeys(env.MCP_API_KEY),
    publicBaseUrl: stripTrailingSlash(clean(env.PUBLIC_BASE_URL)),
    waitSeconds: integerEnv(env.WAIT_SECONDS, DEFAULT_WAIT_SECONDS, 0, 300),
    jobTtlSeconds: integerEnv(env.JOB_TTL_SECONDS, DEFAULT_JOB_TTL_SECONDS, MIN_KV_TTL_SECONDS, 7 * 24 * 60 * 60),
    maxMessageBytes: integerEnv(env.MAX_MESSAGE_BYTES, DEFAULT_MAX_MESSAGE_BYTES, 1, 64 * 1024),
    webhookTimeoutMs: integerEnv(env.WEBHOOK_TIMEOUT_MS, DEFAULT_WEBHOOK_TIMEOUT_MS, 1000, 30_000),
    pollIntervalMs: DEFAULT_POLL_INTERVAL_MS,
  };
}

function botConfig(env: EnvMap, envPrefix: string, replyName = `${envPrefix}_REPLY_SECRET`) {
  return { envPrefix, webhookUrl: clean(env[`${envPrefix}_WEBHOOK_URL`]),
    webhookKey: clean(env[`${envPrefix}_WEBHOOK_KEY`]), replySecret: clean(env[replyName]) };
}

export interface UpstashCredentials {
  url: string;
  token: string;
}

export function readUpstash(env: EnvMap): UpstashCredentials | null {
  const upstashUrl = clean(env.UPSTASH_REDIS_REST_URL);
  const upstashToken = clean(env.UPSTASH_REDIS_REST_TOKEN);
  if (upstashUrl || upstashToken) {
    if (!upstashUrl || !upstashToken) {
      throw new Error('Incomplete Upstash Redis REST configuration. Set both UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN.');
    }
    return { url: stripTrailingSlash(upstashUrl), token: upstashToken };
  }

  const kvUrl = clean(env.KV_REST_API_URL);
  const kvToken = clean(env.KV_REST_API_TOKEN);
  if (kvUrl || kvToken) {
    if (!kvUrl || !kvToken) {
      throw new Error('Incomplete Vercel KV REST configuration. Set both KV_REST_API_URL and KV_REST_API_TOKEN.');
    }
    return { url: stripTrailingSlash(kvUrl), token: kvToken };
  }

  return null;
}

function clean(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

function stripTrailingSlash(value: string): string;
function stripTrailingSlash(value: string | undefined): string | undefined;
function stripTrailingSlash(value: string | undefined): string | undefined {
  if (!value) return undefined;
  return value.replace(/\/+$/, '');
}

function integerEnv(raw: string | undefined, fallback: number, min: number, max: number): number {
  if (raw === undefined || raw.trim() === '') return fallback;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

export function duplicateReplySecrets(config: AppConfig): Bot[] {
  return BOTS.filter((bot) => {
    const secret = config.bots[bot].replySecret;
    return secret !== undefined && BOTS.some((other) => other !== bot && config.bots[other].replySecret === secret);
  });
}

export function replySecretEnvName(config: AppConfig, bot: Bot): string {
  return bot === 'grok-bot' ? 'REPLY_SECRET' : `${config.bots[bot].envPrefix}_REPLY_SECRET`;
}
