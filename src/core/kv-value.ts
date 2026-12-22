import { MIN_KV_TTL_SECONDS } from './constants';
import type { KvBinding } from './kv-store';
import { upstashCommand } from './upstash-store';

/**
 * Small key/value store for OAuth records (clients, codes, tokens).
 * Keys are already hashed or random; values are JSON strings.
 */
export interface ValueStore {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, ttlSeconds: number): Promise<void>;
  /** Reads and removes the key. Atomic where the backend allows it. */
  take(key: string): Promise<string | null>;
  delete(key: string): Promise<void>;
}

export class MemoryValueStore implements ValueStore {
  private readonly values = new Map<string, { value: string; expiresAt: number }>();

  constructor(private readonly now: () => number = () => Date.now()) {}

  async get(key: string): Promise<string | null> {
    const entry = this.values.get(key);
    if (!entry) return null;
    if (this.now() >= entry.expiresAt) {
      this.values.delete(key);
      return null;
    }
    return entry.value;
  }

  async put(key: string, value: string, ttlSeconds: number): Promise<void> {
    this.values.set(key, { value, expiresAt: this.now() + ttlSeconds * 1000 });
  }

  async take(key: string): Promise<string | null> {
    const value = await this.get(key);
    this.values.delete(key);
    return value;
  }

  async delete(key: string): Promise<void> {
    this.values.delete(key);
  }
}

/**
 * Workers KV. KV has no atomic get-and-delete, so `take` is a read followed by a delete.
 * Two requests racing on the same code can both read it. PKCE still binds the code to
 * the client that started the flow, and codes live for minutes.
 */
export class KvValueStore implements ValueStore {
  constructor(
    private readonly kv: KvBinding,
    private readonly keyPrefix = 'oauth:',
  ) {}

  async get(key: string): Promise<string | null> {
    const value = await this.kv.get(this.key(key));
    return value === null || value === '' ? null : value;
  }

  async put(key: string, value: string, ttlSeconds: number): Promise<void> {
    await this.kv.put(this.key(key), value, { expirationTtl: Math.max(MIN_KV_TTL_SECONDS, ttlSeconds) });
  }

  async take(key: string): Promise<string | null> {
    const value = await this.get(key);
    if (value !== null) await this.delete(key);
    return value;
  }

  async delete(key: string): Promise<void> {
    if (this.kv.delete) {
      await this.kv.delete(this.key(key));
      return;
    }
    await this.kv.put(this.key(key), '', { expirationTtl: MIN_KV_TTL_SECONDS });
  }

  private key(key: string): string {
    return `${this.keyPrefix}${key}`;
  }
}

export class UpstashValueStore implements ValueStore {
  constructor(
    private readonly url: string,
    private readonly token: string,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly keyPrefix = 'grok-bot-mcp:oauth:',
  ) {}

  async get(key: string): Promise<string | null> {
    const result = await this.command(['GET', this.key(key)]);
    return typeof result === 'string' ? result : null;
  }

  async put(key: string, value: string, ttlSeconds: number): Promise<void> {
    await this.command(['SET', this.key(key), value, 'EX', String(Math.max(1, ttlSeconds))]);
  }

  async take(key: string): Promise<string | null> {
    const result = await this.command(['GETDEL', this.key(key)]);
    return typeof result === 'string' ? result : null;
  }

  async delete(key: string): Promise<void> {
    await this.command(['DEL', this.key(key)]);
  }

  private key(key: string): string {
    return `${this.keyPrefix}${key}`;
  }

  private command(args: string[]): Promise<unknown> {
    return upstashCommand(this.url, this.token, this.fetchImpl, args);
  }
}
