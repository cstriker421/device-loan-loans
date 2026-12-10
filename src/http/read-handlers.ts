// HTTP edge for the read endpoints: GET /loans and GET /availability
import { listLoans } from '../app/list-loans';
import { countAvailable } from '../app/count-available';
import type { DeviceRepo } from '../domain/device-repo';
import type { LoanRepo } from '../domain/loan-repo';
import type { Authenticate } from '../auth/auth';
import { createEndpoint } from './endpoint';

/** Staff get every active loan; a student gets their own */
export const createListLoansHandler = (getLoans: () => LoanRepo, authenticate: Authenticate) =>
  createEndpoint({
    name: 'loans.list',
    roles: ['student', 'staff'],
    failureMessage: 'Could not list loans.',
    authenticate,
    buildDeps: getLoans,
    run: async ({ user, deps }) => {
      const loans = await listLoans(deps, { userId: user.userId, isStaff: user.roles.includes('staff') });
      return { status: 200, outcome: 'listed', body: { loans } };
    },
  });

/** ?modelIds=dm-001,dm-002 -> { availability: { "dm-001": 2, ... } }. Called by the Catalogue Service with the user's token */
export const createAvailabilityHandler = (getDevices: () => DeviceRepo, authenticate: Authenticate) =>
  createEndpoint({
    name: 'availability',
    roles: ['student', 'staff'],
    failureMessage: 'Could not count available devices.',
    authenticate,
    buildDeps: getDevices,
    run: async ({ request, deps }) => {
      const modelIds = (request.query.get('modelIds') ?? '').split(',').map((id) => id.trim()).filter(Boolean);
      return { status: 200, outcome: 'counted', body: { availability: await countAvailable(deps, modelIds) } };
    },
  });
