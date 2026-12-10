import { app } from '@azure/functions';
import { authenticate, createReserveLoanDeps } from '../config/appServices';
import { createReserveLoanHandler } from '../http/reserve-loan-handler';

// POST /api/loans   headers: Authorization (student token), Idempotency-Key   body: { "modelId": "dm-001" }
app.http('reserve-loan-http', {
  methods: ['POST'],
  authLevel: 'anonymous', // access is decided by the JWT, not a function key
  route: 'loans',
  handler: createReserveLoanHandler(createReserveLoanDeps, authenticate),
});
