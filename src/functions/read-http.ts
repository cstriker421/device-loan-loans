import { app } from '@azure/functions';
import { authenticate, getDeviceRepo, getLoanRepo } from '../config/appServices';
import { createAvailabilityHandler, createListLoansHandler } from '../http/read-handlers';

// GET /api/loans   headers: Authorization (staff: active loans, student: own loans)
app.http('list-loans-http', {
  methods: ['GET'],
  authLevel: 'anonymous',
  route: 'loans',
  handler: createListLoansHandler(getLoanRepo, authenticate),
});

// GET /api/availability?modelIds=dm-001,dm-002   headers: Authorization (any signed-in role)
app.http('availability-http', {
  methods: ['GET'],
  authLevel: 'anonymous',
  route: 'availability',
  handler: createAvailabilityHandler(getDeviceRepo, authenticate),
});
