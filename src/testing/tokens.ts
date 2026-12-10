// Test support: a real token checker over a locally generated key, and a way to sign test tokens
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from 'jose';
import { createAuthenticator } from '../auth/auth';

export const ISSUER = 'https://tenant.example.auth0.com/';
export const AUDIENCE = 'https://deviceloan.api';

export async function testAuth() {
  const pair = await generateKeyPair('RS256');
  const jwk = { ...(await exportJWK(pair.publicKey)), kid: 'test-key', alg: 'RS256', use: 'sig' };
  const authenticate = createAuthenticator({ issuer: ISSUER, audience: AUDIENCE }, createLocalJWKSet({ keys: [jwk] }));
  const tokenFor = (roles: unknown, sub: string | null = 'auth0|alice', overrides: { iss?: string; aud?: string; exp?: number | string } = {}) => {
    const jwt = new SignJWT({ [`${AUDIENCE}/roles`]: roles })
      .setProtectedHeader({ alg: 'RS256', kid: 'test-key' })
      .setIssuer(overrides.iss ?? ISSUER)
      .setAudience(overrides.aud ?? AUDIENCE)
      .setIssuedAt()
      .setExpirationTime(overrides.exp ?? '1h');
    if (sub !== null) jwt.setSubject(sub);
    return jwt.sign(pair.privateKey);
  };
  return { authenticate, tokenFor };
}
