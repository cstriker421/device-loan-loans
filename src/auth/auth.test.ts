// The same token checks as the Catalogue Service (the module is copied, so it is tested here too)
import { before, test } from 'node:test';
import { strict as assert } from 'node:assert';
import { generateKeyPair, SignJWT } from 'jose';
import { AuthError, requireRole } from './auth';
import type { AuthUser } from './auth';
import { AUDIENCE, testAuth } from '../testing/tokens';

let auth: Awaited<ReturnType<typeof testAuth>>;
before(async () => { auth = await testAuth(); });

async function rejection(header: string | undefined): Promise<AuthError> {
  try {
    await auth.authenticate(header);
  } catch (error) {
    assert.ok(error instanceof AuthError);
    return error;
  }
  throw new Error('Expected the token to be rejected');
}

test('a valid token gives the subject, known roles and the token', async () => {
  const token = await auth.tokenFor(['staff', 'admin'], 'auth0|staff-1');
  assert.deepEqual(await auth.authenticate(`Bearer ${token}`), { userId: 'auth0|staff-1', roles: ['staff'], token });
});

test('a missing or malformed Authorization header is a 401', async () => {
  for (const header of [undefined, '', 'Basic dXNlcjpwYXNz', 'Bearer ']) {
    const error = await rejection(header);
    assert.equal(error.status, 401);
    assert.equal(error.reason, 'missing_token');
  }
});

test('wrong audience, wrong issuer, expired, no subject or a foreign key are all 401', async () => {
  const foreign = await generateKeyPair('RS256');
  const tokens = [
    await auth.tokenFor(['student'], 'auth0|a', { aud: 'https://other.api' }),
    await auth.tokenFor(['student'], 'auth0|a', { iss: 'https://evil.example.com/' }),
    await auth.tokenFor(['student'], 'auth0|a', { exp: Math.floor(Date.now() / 1000) - 60 }),
    await auth.tokenFor(['student'], null),
    await new SignJWT({ [`${AUDIENCE}/roles`]: ['student'] }).setProtectedHeader({ alg: 'RS256', kid: 'test-key' }).setSubject('auth0|a').setExpirationTime('1h').sign(foreign.privateKey),
    'not-a-jwt',
  ];
  for (const token of tokens) {
    const error = await rejection(`Bearer ${token}`);
    assert.equal(error.status, 401);
    assert.ok(!error.message.includes(token));
  }
});

test('requireRole passes an allowed role and answers 403 otherwise', () => {
  const user = (roles: AuthUser['roles']): AuthUser => ({ userId: 'u', roles, token: 't' });
  assert.doesNotThrow(() => requireRole(user(['student']), 'student', 'staff'));
  assert.throws(() => requireRole(user(['student']), 'staff'), (e: unknown) => e instanceof AuthError && e.status === 403);
  assert.throws(() => requireRole(user([]), 'student'), AuthError);
});
