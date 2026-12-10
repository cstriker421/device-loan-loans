// App layer (staff mark a loan collected or returned)
// The loan is the record of truth, so it changes first (guarded by its version); the device follows.
// A retry of a request whose device step failed finds the loan already changed and repairs the device,
// so repeating the request is always safe.
import { collectLoan, returnLoan } from '../domain/loan';
import type { Loan, LoanStatus } from '../domain/loan';
import { collectDevice, releaseDevice, returnDevice } from '../domain/device';
import type { Device, DeviceStatus } from '../domain/device';
import { DomainValidationError, InvalidTransitionError } from '../domain/errors';
import type { DeviceRepo } from '../domain/device-repo';
import type { LoanRepo } from '../domain/loan-repo';
import { ConcurrencyError, NotFoundError } from '../domain/persistence';
import type { EventPublisher } from './events';
import type { Logger } from './logger';

export type LoanAction = 'collect' | 'return';

export type ChangeLoanDeps = {
  devices: DeviceRepo;
  loans: LoanRepo;
  events: EventPublisher;
  log: Logger;
  now: () => Date;
};

export type ChangeLoanInput = { loanId: string; staffId: string; action: LoanAction };

export type ChangeLoanResult =
  | { outcome: 'changed'; loan: Loan }
  /** Already in the requested state (a retry or a second click), nothing new recorded */
  | { outcome: 'already-done'; loan: Loan }
  | { outcome: 'not-found' }
  /** The loan's state doesn't allow this action, e.g. returning a loan that was never collected */
  | { outcome: 'invalid-state'; status: LoanStatus };

const TARGET = { collect: 'collected', return: 'returned' } as const;
const DEVICE_STATUS_FOR: Record<LoanStatus, DeviceStatus> = {
  reserved: 'reserved',
  collected: 'on-loan',
  returned: 'available',
};
// reserved -> available repairs a device whose earlier "collected" step never happened
const DEVICE_MOVES: Record<string, (device: Device) => Device> = {
  'reserved>on-loan': collectDevice,
  'on-loan>available': returnDevice,
  'reserved>available': releaseDevice,
};
const MAX_ATTEMPTS = 3;
const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

/** Brings the device in line with its loan (re-reads and retries if someone else changed it first) */
async function syncDevice({ devices, log }: ChangeLoanDeps, loan: Loan): Promise<void> {
  const wanted = DEVICE_STATUS_FOR[loan.status];
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const found = await devices.get(loan.modelId, loan.deviceId);
    if (!found) {
      log.error('loan.device.missing', { loanId: loan.id, deviceId: loan.deviceId });
      return;
    }
    if (found.item.status === wanted) return;
    const move = DEVICE_MOVES[`${found.item.status}>${wanted}`];
    if (!move) {
      log.error('loan.device.unexpected_state', { loanId: loan.id, deviceId: loan.deviceId, status: found.item.status, wanted });
      return;
    }
    try {
      await devices.replace(move(found.item), found.version);
      return;
    } catch (error) {
      if (!(error instanceof ConcurrencyError)) throw error;
    }
  }
  throw new Error(`Device "${loan.deviceId}" kept changing; gave up after ${MAX_ATTEMPTS} attempts`);
}

export async function changeLoanStatus(
  deps: ChangeLoanDeps,
  input: ChangeLoanInput,
): Promise<ChangeLoanResult> {
  const { loans, events, log, now } = deps;
  const { loanId, staffId, action } = input;
  if (!ID_PATTERN.test(loanId)) {
    throw new DomainValidationError(['loanId is required: 1-64 characters, letters, digits, "-" or "_"']);
  }
  const target = TARGET[action];

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const current = await loans.findById(loanId);
    if (!current) {
      log.info(`loan.${action}.not_found`, { loanId });
      return { outcome: 'not-found' };
    }
    if (current.item.status === target) {
      await syncDevice(deps, current.item);
      log.info(`loan.${action}.replayed`, { loanId });
      return { outcome: 'already-done', loan: current.item };
    }

    let next: Loan;
    try {
      next = action === 'collect'
        ? collectLoan(current.item, staffId, now())
        : returnLoan(current.item, staffId, now());
    } catch (error) {
      if (!(error instanceof InvalidTransitionError)) throw error;
      log.info(`loan.${action}.invalid_state`, { loanId, status: current.item.status });
      return { outcome: 'invalid-state', status: current.item.status };
    }

    try {
      await loans.replace(next, current.version);
    } catch (error) {
      if (error instanceof ConcurrencyError) {
        log.warn(`loan.${action}.conflict`, { loanId, attempt });
        continue; // someone else changed it: re-read and decide again
      }
      if (error instanceof NotFoundError) return { outcome: 'not-found' };
      throw error;
    }

    await syncDevice(deps, next);
    const at = next.status === 'collected' ? next.collectedAt! : next.returnedAt!;
    log.info(`loan.${target}`, { loanId, deviceId: next.deviceId, modelId: next.modelId });
    try {
      await events.publish({
        type: `loan.${target}`,
        loanId,
        studentId: next.studentId,
        modelId: next.modelId,
        deviceId: next.deviceId,
        at,
      });
    } catch (error) {
      // The change is recorded; a lost event means a lost email, so it must be visible
      log.error('event.publish_failed', { loanId, type: `loan.${target}`, reason: error instanceof Error ? error.message : String(error) });
    }
    return { outcome: 'changed', loan: next };
  }
  throw new Error(`Loan "${loanId}" kept changing; gave up after ${MAX_ATTEMPTS} attempts`);
}
