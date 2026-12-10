// Auth layer: loads the Auth0 signing keys (JWKS) over HTTPS and caches them in memory.
// Uses Node's built-in fetch with an explicit timeout so a failure names its real cause.

import { createLocalJWKSet } from 'jose';
import type { JSONWebKeySet, JWTVerifyGetKey } from 'jose';

type FetchLike = (
  url: string,
  init: { signal: AbortSignal },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export type JwksOptions = {
  /** Give up on one download after this long. */
  timeoutMs?: number;
  /** Re-download the keys after this long, even if nothing looks wrong. */
  cacheMs?: number;
  /** Minimum gap between downloads triggered by an unknown key id (key rotation). */
  cooldownMs?: number;
  fetchFn?: FetchLike;
};

export function createCachedJwks(url: string, options: JwksOptions = {}): JWTVerifyGetKey {
  const { timeoutMs = 10_000, cacheMs = 10 * 60_000, cooldownMs = 30_000, fetchFn = fetch } = options;

  let keys: JWTVerifyGetKey | undefined;
  let loadedAt = 0;
  let pending: Promise<void> | undefined;

  // Concurrent callers share one download.
  const load = (): Promise<void> => {
    if (!pending) {
      pending = (async () => {
        try {
          const response = await fetchFn(url, { signal: AbortSignal.timeout(timeoutMs) });
          if (!response.ok) throw new Error(`JWKS request failed with HTTP ${response.status}`);
          keys = createLocalJWKSet((await response.json()) as JSONWebKeySet);
          loadedAt = Date.now();
        } finally {
          pending = undefined;
        }
      })();
    }
    return pending;
  };

  return async (header, token) => {
    if (!keys || Date.now() - loadedAt > cacheMs) {
      try {
        await load();
      } catch (error) {
        if (!keys) throw error; // nothing cached yet
        // otherwise keep verifying with the keys we already have
      }
    }
    try {
      return await keys!(header, token);
    } catch (error) {
      const unknownKey = (error as { code?: string }).code === 'ERR_JWKS_NO_MATCHING_KEY';
      if (unknownKey && Date.now() - loadedAt > cooldownMs) {
        await load(); // Auth0 may have rotated its keys
        return keys!(header, token);
      }
      throw error;
    }
  };
}
