// Collect, return, list and availability endpoints, run with real token checks over in-memory repos
import { before, test } from 'node:test';
import { strict as assert } from 'node:assert';
import type { HttpRequest, InvocationContext } from '@azure/functions';
import { createLoanActionHandler } from './loan-action-handler';
import { createAvailabilityHandler, createListLoansHandler } from './read-handlers';
import type { ChangeLoanDeps } from '../app/change-loan-status';
import { FakeEventPublisher } from '../infra/fake-event-publisher';
import { createDevice, reserveDevice } from '../domain/device';
import { createLoan } from '../domain/loan';
import type { Loan } from '../domain/loan';
import { MemoryDevices, MemoryLoans } from '../testing/memory-repos';
import { testAuth } from '../testing/tokens';

let auth: Awaited<ReturnType<typeof testAuth>>;
let staff: string, student: string, otherStudent: string;
before(async () => {
  auth = await testAuth();
  staff = `Bearer ${await auth.tokenFor(['staff'], 'auth0|staff-1')}`;
  student = `Bearer ${await auth.tokenFor(['student'], 'auth0|alice')}`;
  otherStudent = `Bearer ${await auth.tokenFor(['student'], 'auth0|bob')}`;
});

const NOW = new Date('2026-12-10T12:00:00.000Z');
const loanFor = (id: string, studentId: string, deviceId: string) =>
  createLoan({ id, deviceId, modelId: 'dm-001', studentId, idempotencyKey: `key-${id}-0000` }, new Date('2026-12-10T09:00:00.000Z'));

function setup() {
  const devices = new MemoryDevices().seed(
    reserveDevice(createDevice({ id: 'dev-1', modelId: 'dm-001', assetTag: 'T1' })),
    reserveDevice(createDevice({ id: 'dev-2', modelId: 'dm-001', assetTag: 'T2' })),
    createDevice({ id: 'dev-3', modelId: 'dm-001', assetTag: 'T3' }),
    createDevice({ id: 'dev-9', modelId: 'dm-002', assetTag: 'T9' }),
  );
  const loans = new MemoryLoans().seed(loanFor('loan-a', 'auth0|alice', 'dev-1'), loanFor('loan-b', 'auth0|bob', 'dev-2'));
  const lines: string[] = [];
  const context = { info: (m: string) => lines.push(m), warn: (m: string) => lines.push(m), error: (m: string) => lines.push(m) } as unknown as InvocationContext;
  const buildDeps = (log: ChangeLoanDeps['log']): ChangeLoanDeps => ({ devices, loans, events: new FakeEventPublisher(log), log, now: () => NOW });
  return {
    devices, loans, context,
    events: () => lines.map((l) => JSON.parse(l)),
    collect: createLoanActionHandler('collect', buildDeps, auth.authenticate),
    giveBack: createLoanActionHandler('return', buildDeps, auth.authenticate),
    list: createListLoansHandler(() => loans, auth.authenticate),
    availability: createAvailabilityHandler(() => devices, auth.authenticate),
  };
}

const req = (authorization?: string, params: Record<string, string> = {}, query = '') =>
  ({
    headers: new Headers(authorization ? { authorization } : {}),
    params,
    query: new URLSearchParams(query),
  }) as unknown as HttpRequest;

type Body = { loan?: Loan; loans?: Loan[]; availability?: Record<string, number>; error?: { code: string } };

test('journey: staff collect then return a loan, with events in the log and the unit free again', async () => {
  const { collect, giveBack, context, devices, events } = setup();
  const collected = await collect(req(staff, { loanId: 'loan-a' }), context);
  assert.equal(collected.status, 200);
  assert.equal((collected.jsonBody as Body).loan?.collectedBy, 'auth0|staff-1');
  const returned = await giveBack(req(staff, { loanId: 'loan-a' }), context);
  assert.equal(returned.status, 200);
  assert.equal((returned.jsonBody as Body).loan?.status, 'returned');
  assert.equal(devices.statusOf('dev-1'), 'available');
  const published = events().filter((e) => e.event === 'event.published').map((e) => e.type);
  assert.deepEqual(published, ['loan.collected', 'loan.returned']);
});

test('the caller\'s correlation id is echoed back and stamped on every log line, events included', async () => {
  const { collect, context, events } = setup();
  const request = { ...req(staff, { loanId: 'loan-a' }), headers: new Headers({ authorization: staff, 'x-correlation-id': 'corr-123' }) } as unknown as HttpRequest;
  const res = await collect(request, context);
  assert.equal((res.headers as Record<string, string>)['x-correlation-id'], 'corr-123');
  const lines = events();
  assert.ok(lines.some((l) => l.event === 'event.published'));
  assert.ok(lines.every((l) => l.correlationId === 'corr-123'));
});

test('a student trying to collect or return gets 403 and nothing changes', async () => {
  const { collect, giveBack, context, loans } = setup();
  assert.equal((await collect(req(student, { loanId: 'loan-a' }), context)).status, 403);
  assert.equal((await giveBack(req(student, { loanId: 'loan-a' }), context)).status, 403);
  assert.equal(loans.store.get('loan-a')!.item.status, 'reserved');
});

test('every protected endpoint answers 401 without a token', async () => {
  const { collect, giveBack, list, availability, context } = setup();
  for (const handler of [collect, giveBack, list, availability]) {
    const res = await handler(req(undefined, { loanId: 'loan-a' }, 'modelIds=dm-001'), context);
    assert.equal(res.status, 401);
  }
});

test('collect: 404 for an unknown loan, 409 for returning a loan never collected', async () => {
  const { collect, giveBack, context } = setup();
  const missing = await collect(req(staff, { loanId: 'nope' }), context);
  assert.equal(missing.status, 404);
  assert.equal((missing.jsonBody as Body).error?.code, 'loan_not_found');
  const early = await giveBack(req(staff, { loanId: 'loan-a' }), context);
  assert.equal(early.status, 409);
  assert.equal((early.jsonBody as Body).error?.code, 'invalid_state');
});

test('list: staff see every active loan, a student sees only their own', async () => {
  const { list, context } = setup();
  const forStaff = await list(req(staff), context);
  assert.deepEqual((forStaff.jsonBody as Body).loans?.map((l) => l.id).sort(), ['loan-a', 'loan-b']);
  const forAlice = await list(req(student), context);
  assert.deepEqual((forAlice.jsonBody as Body).loans?.map((l) => l.id), ['loan-a']);
  const forBob = await list(req(otherStudent), context);
  assert.deepEqual((forBob.jsonBody as Body).loans?.map((l) => l.id), ['loan-b']);
});

test('availability: counts per requested model, unknown models count zero', async () => {
  const { availability, context } = setup();
  const res = await availability(req(student, {}, 'modelIds=dm-001,dm-002,dm-404'), context);
  assert.equal(res.status, 200);
  assert.deepEqual((res.jsonBody as Body).availability, { 'dm-001': 1, 'dm-002': 1, 'dm-404': 0 });
});

test('availability: 400 when no models or a malformed id is asked for', async () => {
  const { availability, context } = setup();
  assert.equal((await availability(req(staff, {}, ''), context)).status, 400);
  assert.equal((await availability(req(staff, {}, 'modelIds=bad id!'), context)).status, 400);
});
