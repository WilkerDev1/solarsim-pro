import type { KVNamespace } from '@cloudflare/workers-types';

/** Bindings declared in wrangler.toml; never imported by desktop contracts. */
export interface Env {
  PROPOSALS_KV: KVNamespace;
  AUTH_API_URL: string;
}
