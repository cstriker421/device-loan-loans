// HTTP edge for POST /loans (students only): the student is the token's subject, never a header
import { reserveLoan } from '../app/reserve-loan';
import type { ReserveLoanDeps } from '../app/reserve-loan';
import type { Logger } from '../app/logger';
import type { Authenticate } from '../auth/auth';
import { createEndpoint, errorBody } from './endpoint';

export type BuildDeps = (log: Logger) => ReserveLoanDeps;

export function createReserveLoanHandler(buildDeps: BuildDeps, authenticate: Authenticate) {
  return createEndpoint({
    name: 'loans.reserve',
    roles: ['student'],
    failureMessage: 'Could not reserve the device.',
    authenticate,
    buildDeps,
    run: async ({ request, user, deps }) => {
      const idempotencyKey = request.headers.get('idempotency-key') ?? '';
      let body: unknown;
      try {
        body = await request.json();
      } catch {
        return { status: 400, outcome: 'invalid-json', body: errorBody('invalid_request', 'The request body must be valid JSON.') };
      }
      const rawModelId = (body as { modelId?: unknown } | null)?.modelId;
      const modelId = typeof rawModelId === 'string' ? rawModelId : '';

      const result = await reserveLoan(deps, { studentId: user.userId, modelId, idempotencyKey });
      switch (result.outcome) {
        case 'reserved':
          return { status: 201, outcome: 'reserved', body: { loan: result.loan } };
        case 'already-reserved':
          return { status: 200, outcome: 'already-reserved', body: { loan: result.loan } };
        case 'unavailable':
          return { status: 409, outcome: 'unavailable', body: errorBody('no_unit_available', 'No device of that model is available right now.') };
      }
    },
  });
}
