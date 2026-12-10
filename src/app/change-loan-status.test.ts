import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { changeLoanStatus } from './change-loan-status';
import type { ChangeLoanDeps } from './change-loan-status';
import type { EventPublisher, LoanEvent } from './events';
import { collectDevice, createDevice, reserveDevice } from '../domain/device';
import { collectLoan, createLoan } from '../domain/loan';
import type { Loan } from '../domain/loan';
import { DomainValidationError } from '../domain/errors';
import { MemoryDevices, MemoryLoans, recordingLog } from '../testing/memory-repos';

const RESERVED_AT = new Date('2026-12-10T09:00:00.000Z');
const NOW = new Date('2026-12-10T11:30:00.000Z');
const STAFF = 'auth0|staff-1';

class RecordingEvents implements EventPublisher {
  published: LoanEvent[] = [];
  failWith?: Error;
  async publish(event: LoanEvent) { if (this.failWith) throw this.failWith; this.published.push(event); }
}

const reservedLoan = (): Loan => createLoan(
  { id: 'loan-1', deviceId: 'dev-1', modelId: 'dm-001', studentId: 'auth0|alice', idempotencyKey: 'key-alice-0001' },
  RESERVED_AT,
);
const unit = () => createDevice({ id: 'dev-1', modelId: 'dm-001', assetTag: 'TAG-1' });

/** A reserved loan and its reserved device, as a fresh reservation leaves them */
function setup(loan: Loan = reservedLoan(), deviceStatus: 'reserved' | 'on-loan' = 'reserved') {
  const device = deviceStatus === 'reserved' ? reserveDevice(unit()) : collectDevice(reserveDevice(unit()));
  const devices = new MemoryDevices().seed(device);
  const loans = new MemoryLoans().seed(loan);
  const events = new RecordingEvents();
  const rec = recordingLog();
  const deps: ChangeLoanDeps = { devices, loans, events, log: rec.log, now: () => NOW };
  return { devices, loans, events, rec, deps };
}

test('collect: the loan records who and when, the device goes on loan, an event is published', async () => {
  const { devices, loans, events, deps } = setup();
  const result = await changeLoanStatus(deps, { loanId: 'loan-1', staffId: STAFF, action: 'collect' });
  assert.equal(result.outcome, 'changed');
  const stored = loans.store.get('loan-1')!.item;
  assert.equal(stored.status, 'collected');
  assert.equal(stored.collectedAt, NOW.toISOString());
  assert.equal(stored.collectedBy, STAFF);
  assert.equal(devices.statusOf('dev-1'), 'on-loan');
  assert.deepEqual(events.published.map((e) => e.type), ['loan.collected']);
  assert.equal(events.published[0].studentId, 'auth0|alice');
});

test('return: the loan is closed, the unit is available again, an event is published', async () => {
  const { devices, loans, events, deps } = setup(collectLoan(reservedLoan(), STAFF, NOW), 'on-loan');
  const result = await changeLoanStatus(deps, { loanId: 'loan-1', staffId: 'auth0|staff-2', action: 'return' });
  assert.equal(result.outcome, 'changed');
  const stored = loans.store.get('loan-1')!.item;
  assert.equal(stored.status, 'returned');
  assert.equal(stored.returnedBy, 'auth0|staff-2');
  assert.equal(devices.statusOf('dev-1'), 'available');
  assert.equal(await devices.countAvailable('dm-001'), 1);
  assert.deepEqual(events.published.map((e) => e.type), ['loan.returned']);
});

test('a repeated request is safe: "already-done", nothing changes and no second event', async () => {
  const { loans, events, deps } = setup();
  await changeLoanStatus(deps, { loanId: 'loan-1', staffId: STAFF, action: 'collect' });
  const versionAfterFirst = loans.store.get('loan-1')!.version;
  const again = await changeLoanStatus(deps, { loanId: 'loan-1', staffId: 'auth0|staff-2', action: 'collect' });
  assert.equal(again.outcome, 'already-done');
  assert.equal(loans.store.get('loan-1')!.version, versionAfterFirst);
  assert.equal(loans.store.get('loan-1')!.item.collectedBy, STAFF);
  assert.equal(events.published.length, 1);
});

test('returning a loan that was never collected is refused with its current state', async () => {
  const { loans, devices, events, deps } = setup();
  const result = await changeLoanStatus(deps, { loanId: 'loan-1', staffId: STAFF, action: 'return' });
  assert.deepEqual(result, { outcome: 'invalid-state', status: 'reserved' });
  assert.equal(loans.store.get('loan-1')!.item.status, 'reserved');
  assert.equal(devices.statusOf('dev-1'), 'reserved');
  assert.equal(events.published.length, 0);
});

test('collecting a returned loan is refused', async () => {
  const { deps } = setup();
  await changeLoanStatus(deps, { loanId: 'loan-1', staffId: STAFF, action: 'collect' });
  await changeLoanStatus(deps, { loanId: 'loan-1', staffId: STAFF, action: 'return' });
  const result = await changeLoanStatus(deps, { loanId: 'loan-1', staffId: STAFF, action: 'collect' });
  assert.deepEqual(result, { outcome: 'invalid-state', status: 'returned' });
});

test('an unknown loan gives "not-found", and a malformed id is rejected before any lookup', async () => {
  const { deps } = setup();
  assert.deepEqual(await changeLoanStatus(deps, { loanId: 'nope', staffId: STAFF, action: 'collect' }), { outcome: 'not-found' });
  await assert.rejects(() => changeLoanStatus(deps, { loanId: 'bad id!', staffId: STAFF, action: 'collect' }), DomainValidationError);
});

test('two staff marking the same loan at once: one records it, the other sees "already-done"', async () => {
  const { loans, events, rec, deps } = setup();
  let raced = false;
  loans.beforeReplace = () => {
    if (raced) return;
    raced = true; // the other desk saves first, between our read and our write
    loans.bump('loan-1', (l) => collectLoan(l, 'auth0|staff-other', NOW));
  };
  const result = await changeLoanStatus(deps, { loanId: 'loan-1', staffId: STAFF, action: 'collect' });
  assert.equal(result.outcome, 'already-done');
  assert.equal(loans.store.get('loan-1')!.item.collectedBy, 'auth0|staff-other');
  assert.ok(rec.names().includes('loan.collect.conflict'));
  assert.equal(events.published.length, 0);
});

test('if the device step fails, a retry finds the loan done and repairs the device', async () => {
  const { devices, deps } = setup(collectLoan(reservedLoan(), STAFF, NOW), 'on-loan');
  devices.failReplaceWith = new Error('Cosmos unavailable');
  await assert.rejects(() => changeLoanStatus(deps, { loanId: 'loan-1', staffId: STAFF, action: 'return' }), /Cosmos unavailable/);
  assert.equal(devices.statusOf('dev-1'), 'on-loan'); // loan returned, device not yet
  devices.failReplaceWith = undefined;
  const retry = await changeLoanStatus(deps, { loanId: 'loan-1', staffId: STAFF, action: 'return' });
  assert.equal(retry.outcome, 'already-done');
  assert.equal(devices.statusOf('dev-1'), 'available');
});

test('a device left "reserved" by a failed collect is still made available on return', async () => {
  const { devices, deps } = setup(collectLoan(reservedLoan(), STAFF, NOW), 'reserved');
  await changeLoanStatus(deps, { loanId: 'loan-1', staffId: STAFF, action: 'return' });
  assert.equal(devices.statusOf('dev-1'), 'available');
});

test('a failed event publish is logged as an error but the change still stands', async () => {
  const { loans, events, rec, deps } = setup();
  events.failWith = new Error('queue down');
  const result = await changeLoanStatus(deps, { loanId: 'loan-1', staffId: STAFF, action: 'collect' });
  assert.equal(result.outcome, 'changed');
  assert.equal(loans.store.get('loan-1')!.item.status, 'collected');
  const failure = rec.events.find((e) => e.event === 'event.publish_failed');
  assert.equal(failure?.level, 'error');
});
