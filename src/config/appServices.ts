// Composition root (the place that decides which adapters the app uses)
// Cosmos settings come from env vars, so each env (dev on work machine, test in Azure)
// can point at its own db

import { randomUUID } from 'node:crypto';
import type { Logger } from '../app/logger';
import type { ReserveLoanDeps } from '../app/reserve-loan';
import type { ChangeLoanDeps } from '../app/change-loan-status';
import { createAuthenticator } from '../auth/auth';
import type { Authenticate } from '../auth/auth';
import { createCachedJwks } from '../auth/jwks';
import { FakeEventPublisher } from '../infra/fake-event-publisher';
import type { DeviceRepo } from '../domain/device-repo';
import type { LoanRepo } from '../domain/loan-repo';
import { CosmosDeviceRepo } from '../infra/cosmos-device-repo';
import { CosmosLoanRepo } from '../infra/cosmos-loan-repo';
import { openContainer } from '../infra/cosmos-options';

// Reads a required setting when it's needed (not at import time)
// The error names the var but never echoes any val
function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value || value.trim() === '') {
    throw new Error(`${name} must be set to a non-empty value.`);
  }
  return value.trim();
}

function openConfiguredContainer(containerVariable: string) {
  const endpoint = requireEnv('COSMOS_ENDPOINT');
  const database = requireEnv('COSMOS_DATABASE_ID');
  const container = requireEnv(containerVariable);
  // Unset in Azure: the Function App's managed identity is used instead of a key
  const key = process.env.COSMOS_KEY?.trim() || undefined;

  // One line saying which db this instance talks to (never log key)
  console.info(
    JSON.stringify({
      event: 'repo.created',
      cosmosHost: new URL(endpoint).host,
      database,
      container,
    }),
  );
  return openContainer({ endpoint, database, container, key });
}

let deviceRepo: DeviceRepo | undefined;
let loanRepo: LoanRepo | undefined;

/** Lazy singleton (built on first use then reused for every later call) */
export function getDeviceRepo(): DeviceRepo {
  deviceRepo ??= new CosmosDeviceRepo(openConfiguredContainer('COSMOS_DEVICES_CONTAINER_ID'));
  return deviceRepo;
}

export function getLoanRepo(): LoanRepo {
  loanRepo ??= new CosmosLoanRepo(openConfiguredContainer('COSMOS_LOANS_CONTAINER_ID'));
  return loanRepo;
}

export function createReserveLoanDeps(log: Logger): ReserveLoanDeps {
  return {
    devices: getDeviceRepo(),
    loans: getLoanRepo(),
    log,
    newId: () => randomUUID(),
    now: () => new Date(),
  };
}

export function createChangeLoanDeps(log: Logger): ChangeLoanDeps {
  return {
    devices: getDeviceRepo(),
    loans: getLoanRepo(),
    events: new FakeEventPublisher(log),
    log,
    now: () => new Date(),
  };
}

let authenticator: Authenticate | undefined;

/**
 * Checks Auth0 tokens against the tenant's public keys (JWKS), so there is no secret to hold.
 * Built on the first request, so a missing setting fails that request rather than the whole app.
 */
export const authenticate: Authenticate = (header) => {
  if (!authenticator) {
    const domain = requireEnv('AUTH0_DOMAIN');
    if (domain.includes('/')) {
      throw new Error('AUTH0_DOMAIN must be a bare host name without https:// or a path.');
    }
    authenticator = createAuthenticator(
      { issuer: `https://${domain}/`, audience: requireEnv('AUTH0_AUDIENCE') },
      createCachedJwks(`https://${domain}/.well-known/jwks.json`),
    );
  }
  return authenticator(header);
};
