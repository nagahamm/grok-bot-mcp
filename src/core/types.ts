export const BOTS = ['grok-bot', 'my-engineer', 'operator-dashboard', 'knct-ceo'] as const;
export type Bot = (typeof BOTS)[number];
export interface BotConfig { webhookUrl?: string; webhookKey?: string; replySecret?: string; envPrefix: string; }

export type JobStatus = 'pending' | 'done' | 'error';

export interface JobRecord {
  status: JobStatus;
  bot?: Bot;
  caller: string;
  createdAt: number;
  reply?: string;
  error?: string;
}

export type CompleteResult = 'updated' | 'missing' | 'not_pending';

export interface JobStore {
  create(jobId: string, job: JobRecord, ttlSeconds: number): Promise<boolean>;
  get(jobId: string): Promise<JobRecord | null>;
  complete(jobId: string, job: JobRecord, ttlSeconds: number): Promise<CompleteResult>;
}

export interface NamedKey {
  name: string;
  secret: string;
}

export interface AppConfig {
  bots: Record<Bot, BotConfig>;
  apiKeys: NamedKey[];
  publicBaseUrl: string | undefined;
  waitSeconds: number;
  jobTtlSeconds: number;
  maxMessageBytes: number;
  webhookTimeoutMs: number;
  pollIntervalMs: number;
}

export type LogFields = Record<string, string | number | boolean>;

export type LogFn = (event: string, fields: LogFields) => void;

export interface AppDeps {
  config: AppConfig;
  store: JobStore;
  fetchImpl?: typeof fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  log?: LogFn;
}
