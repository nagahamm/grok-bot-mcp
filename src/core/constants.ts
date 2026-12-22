export const SERVER_NAME = 'grok-bot-mcp';
export const SERVER_VERSION = '0.1.0';

export const DEFAULT_WAIT_SECONDS = 25;
export const DEFAULT_JOB_TTL_SECONDS = 24 * 60 * 60;
export const DEFAULT_MAX_MESSAGE_BYTES = 16 * 1024;
export const DEFAULT_WEBHOOK_TIMEOUT_MS = 8_000;
export const DEFAULT_POLL_INTERVAL_MS = 200;

export const MAX_REPLY_BYTES = 64 * 1024;
export const MAX_REPLY_BODY_BYTES = 128 * 1024;
export const MAX_THREAD_ID_CHARS = 256;
export const MAX_KEY_NAME_CHARS = 64;
export const MIN_KV_TTL_SECONDS = 60;

export const WEBHOOK_TIMEOUT_MS = DEFAULT_WEBHOOK_TIMEOUT_MS;

export const MIN_OWNER_PASSWORD_CHARS = 16;
export const OAUTH_SCOPE = 'mcp';
export const OAUTH_CODE_TTL_SECONDS = 5 * 60;
export const OAUTH_ACCESS_TTL_SECONDS = 60 * 60;
export const OAUTH_REFRESH_TTL_SECONDS = 30 * 24 * 60 * 60;
export const OAUTH_CLIENT_TTL_SECONDS = 365 * 24 * 60 * 60;
/** Wrong owner passwords allowed per window before the approve form locks. */
export const OAUTH_MAX_FAILURES = 10;
export const OAUTH_FAILURE_WINDOW_SECONDS = 15 * 60;
export const OAUTH_MAX_BODY_BYTES = 16 * 1024;
