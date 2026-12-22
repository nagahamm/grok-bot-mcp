import { readUpstash, type EnvMap } from './config';
import { KvJobStore, type KvBinding } from './kv-store';
import { MemoryJobStore } from './memory-store';
import { UpstashJobStore } from './upstash-store';
import { KvValueStore, MemoryValueStore, UpstashValueStore, type ValueStore } from './kv-value';
import type { JobStore } from './types';

export type StoreKind = 'upstash' | 'kv' | 'memory';

export interface StoreSelection {
  store: JobStore;
  /** Same backend as `store`, used for OAuth records. */
  values: ValueStore;
  kind: StoreKind;
}

export function createStore(
  env: EnvMap,
  options?: { kv?: KvBinding; now?: () => number; fetchImpl?: typeof fetch },
): StoreSelection {
  const now = options?.now;
  const upstash = readUpstash(env);
  if (upstash) {
    return {
      kind: 'upstash',
      store: new UpstashJobStore(upstash.url, upstash.token, options?.fetchImpl, now),
      values: new UpstashValueStore(upstash.url, upstash.token, options?.fetchImpl),
    };
  }
  if (options?.kv) {
    return { kind: 'kv', store: new KvJobStore(options.kv, now), values: new KvValueStore(options.kv) };
  }
  return { kind: 'memory', store: new MemoryJobStore(now), values: new MemoryValueStore(now) };
}
