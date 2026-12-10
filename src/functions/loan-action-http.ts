import { app } from '@azure/functions';
import { authenticate, createChangeLoanDeps } from '../config/appServices';
import { createLoanActionHandler } from '../http/loan-action-handler';

// POST /api/loans/{loanId}/collect and /return   headers: Authorization (staff token)
app.http('collect-loan-http', {
  methods: ['POST'],
  authLevel: 'anonymous',
  route: 'loans/{loanId}/collect',
  handler: createLoanActionHandler('collect', createChangeLoanDeps, authenticate),
});

app.http('return-loan-http', {
  methods: ['POST'],
  authLevel: 'anonymous',
  route: 'loans/{loanId}/return',
  handler: createLoanActionHandler('return', createChangeLoanDeps, authenticate),
});
