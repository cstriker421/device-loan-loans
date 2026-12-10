import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { SignJWT, exportJWK, generateKeyPair, jwtVerify } from 'jose';
import type { JWK } from 'jose';
import { createCachedJwks } from './jwks';

async function makeKey(kid: string) {
const pair = await generateKeyPair('RS256');
const jwk: JWK = { ...(await exportJWK(pair.publicKey)), kid, alg: 'RS256', use: 'sig' };
const sign = () =>
  new SignJWT({}).setProtectedHeader({ alg: 'RS256', kid }).setIssuedAt().setExpirationTime('1h').sign(pair.privateKey);
return { jwk, sign };
}

/** Fake fetch that serves queued responses and counts calls. */
function fakeFetch(responses: (() => { keys: JWK[] } | Error)[]) {
const state = { calls: 0 };
const fetchFn = async () => {
  const next = responses[Math.min(state.calls, responses.length - 1)]();
  state.calls += 1;
  if (next instanceof Error) throw next;
  return { ok: true, status: 200, json: async () => next };
};
return { fetchFn, state };
}

const URL_ = 'https://tenant.example.auth0.com/.well-known/jwks.json';

test('should download the keys once and reuse them', async () => {
  const k1 = await makeKey('k1');
  const { fetchFn, state } = fakeFetch([() => ({ keys: [k1.jwk] })]);
  const getKey = createCachedJwks(URL_, { fetchFn });
  await jwtVerify(await k1.sign(), getKey);
  await jwtVerify(await k1.sign(), getKey);
  assert.equal(state.calls, 1);
});

test('should share one download between simultaneous callers', async () => {
  const k1 = await makeKey('k1');
  const { fetchFn, state } = fakeFetch([() => ({ keys: [k1.jwk] })]);
  const getKey = createCachedJwks(URL_, { fetchFn });
  const token = await k1.sign();
  await Promise.all([jwtVerify(token, getKey), jwtVerify(token, getKey), jwtVerify(token, getKey)]);
  assert.equal(state.calls, 1);
});

test('should reload when a token uses a key id it has not seen (key rotation)', async () => {
  const k1 = await makeKey('k1');
  const k2 = await makeKey('k2');
  const { fetchFn, state } = fakeFetch([() => ({ keys: [k1.jwk] }), () => ({ keys: [k1.jwk, k2.jwk] })]);
  const getKey = createCachedJwks(URL_, { fetchFn, cooldownMs: 0 });
  await jwtVerify(await k1.sign(), getKey);
  await jwtVerify(await k2.sign(), getKey);
  assert.equal(state.calls, 2);
});

test('should not reload for an unknown key id during the cooldown', async () => {
  const k1 = await makeKey('k1');
  const stranger = await makeKey('stranger');
  const { fetchFn, state } = fakeFetch([() => ({ keys: [k1.jwk] })]);
  const getKey = createCachedJwks(URL_, { fetchFn, cooldownMs: 60_000 });
  await jwtVerify(await k1.sign(), getKey);
  await assert.rejects(jwtVerify(await stranger.sign(), getKey), { code: 'ERR_JWKS_NO_MATCHING_KEY' });
  assert.equal(state.calls, 1);
});

test('should keep verifying with cached keys if a refresh fails', async () => {
  const k1 = await makeKey('k1');
  const { fetchFn, state } = fakeFetch([() => ({ keys: [k1.jwk] }), () => new Error('network down')]);
  const getKey = createCachedJwks(URL_, { fetchFn, cacheMs: 0 });
  await jwtVerify(await k1.sign(), getKey);
  assert.ok(await jwtVerify(await k1.sign(), getKey));
  assert.equal(state.calls, 2);
});

test('should fail with the real cause when the first download fails', async () => {
  const k1 = await makeKey('k1');
  const { fetchFn } = fakeFetch([() => new Error('getaddrinfo ENOTFOUND')]);
  const getKey = createCachedJwks(URL_, { fetchFn });
  await assert.rejects(jwtVerify(await k1.sign(), getKey), /ENOTFOUND/);
});

test('should give up after the timeout', async () => {
  const k1 = await makeKey('k1');
  const hangs = (_url: string, init: { signal: AbortSignal }) =>
    new Promise<never>((_resolve, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason)));
  const getKey = createCachedJwks(URL_, { fetchFn: hangs, timeoutMs: 20 });
  const keepAlive = setTimeout(() => {}, 1000); // AbortSignal.timeout's timer does not hold the test process open
  await assert.rejects(jwtVerify(await k1.sign(), getKey), { name: 'TimeoutError' });
  clearTimeout(keepAlive);
});

test('should reject a non-200 response', async () => {
  const k1 = await makeKey('k1');
  const getKey = createCachedJwks(URL_, { fetchFn: async () => ({ ok: false, status: 503, json: async () => ({}) }) });
  await assert.rejects(jwtVerify(await k1.sign(), getKey), /HTTP 503/);
});
