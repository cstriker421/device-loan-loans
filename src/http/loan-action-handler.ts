// HTTP edge for POST /loans/{loanId}/collect and /return (staff only)
import { changeLoanStatus } from '../app/change-loan-status';
import type { ChangeLoanDeps, LoanAction } from '../app/change-loan-status';
import type { Logger } from '../app/logger';
import type { Authenticate } from '../auth/auth';
import { createEndpoint, errorBody } from './endpoint';

export function createLoanActionHandler(action: LoanAction, buildDeps: (log: Logger) => ChangeLoanDeps, authenticate: Authenticate) {
  return createEndpoint({
    name: `loans.${action}`,
    roles: ['staff'],
    failureMessage: `Could not ${action} the loan.`,
    authenticate,
    buildDeps,
    run: async ({ request, user, deps }) => {
      const result = await changeLoanStatus(deps, { loanId: request.params.loanId ?? '', staffId: user.userId, action });
      switch (result.outcome) {
        case 'changed':
        case 'already-done':
          return { status: 200, outcome: result.outcome, body: { loan: result.loan } };
        case 'not-found':
          return { status: 404, outcome: 'not-found', body: errorBody('loan_not_found', 'No loan has that id.') };
        case 'invalid-state':
          return {
            status: 409,
            outcome: 'invalid-state',
            body: errorBody('invalid_state', `The loan is ${result.status}, so it cannot be ${action === 'collect' ? 'collected' : 'returned'}.`),
          };
      }
    },
  });
}
