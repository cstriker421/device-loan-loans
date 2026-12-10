// Auth layer: checks the Auth0 access token on a request and says who the caller is.
// Keys are passed in (remote JWKS in Azure, a local key set in tests) so nothing here touches the network.

import { jwtVerify } from 'jose';
import type { JWTVerifyGetKey } from 'jose';

export type Role = 'student' | 'staff';
const KNOWN_ROLES: readonly string[] = ['student', 'staff'];

export type AuthConfig = {
  /** Token issuer, exactly as in the token, including the trailing slash. */
  issuer: string;
  /** The API identifier configured in Auth0. */
  audience: string;
};

export type AuthUser = {
  /** The token's `sub`. Use this for ownership and logs, never an email. */
  userId: string;
  roles: Role[];
  /** The raw bearer token, kept so it can be forwarded to the Loan Service. Never log it. */
  token: string;
};

/** Thrown for a rejected caller. `reason` is a short code that is safe to log. */
export class AuthError extends Error {
  constructor(
    readonly status: 401 | 403,
    readonly code: 'unauthorized' | 'forbidden',
    message: string,
    readonly reason: string,
  ) {
    super(message);
    this.name = 'AuthError';
  }
}

export type Authenticate = (authorizationHeader: string | null | undefined) => Promise<AuthUser>;

export function createAuthenticator(config: AuthConfig, getKey: JWTVerifyGetKey): Authenticate {
  // The Auth0 Post-Login Action writes roles under "<audience>/roles".
  const rolesClaim = `${config.audience}/roles`;

  return async (authorizationHeader) => {
    const match = /^Bearer (\S+)$/i.exec(authorizationHeader ?? '');
    if (!match) {
      throw new AuthError(401, 'unauthorized', 'A bearer token is required.', 'missing_token');
    }
    const token = match[1];

    try {
      const { payload } = await jwtVerify(token, getKey, {
        issuer: config.issuer,
        audience: config.audience,
        algorithms: ['RS256'],
      });
      if (!payload.sub) {
        throw new AuthError(401, 'unauthorized', 'The token is not valid.', 'missing_sub');
      }
      const claim = payload[rolesClaim];
      const roles = (Array.isArray(claim) ? claim : []).filter((role): role is Role =>
        KNOWN_ROLES.includes(role),
      );
      return { userId: payload.sub, roles, token };
    } catch (error) {
      if (error instanceof AuthError) throw error;
      // shortcut: any verification failure, including an unreachable JWKS endpoint, answers 401;
      // upgrade to 503 for key-fetch failures if that ever matters in operation.
      const failure = error as { code?: string; name?: string; cause?: { code?: string } };
      const reason = failure.code ?? failure.cause?.code ?? failure.name ?? 'invalid_token';
      throw new AuthError(401, 'unauthorized', 'The token is not valid.', reason);
    }
  };
}

/** Passes if the user holds at least one of the allowed roles, otherwise 403. */
export function requireRole(user: AuthUser, ...allowed: Role[]): void {
  if (!allowed.some((role) => user.roles.includes(role))) {
    throw new AuthError(403, 'forbidden', 'Your role does not allow this action.', 'wrong_role');
  }
}
