// Test support: in-memory repositories that honour the port contracts (versions, conflicts, unique keys)
import type { Device } from '../domain/device';
import type { DeviceRepo } from '../domain/device-repo';
import type { Loan } from '../domain/loan';
import type { LoanRepo } from '../domain/loan-repo';
import { ConcurrencyError, DuplicateError, NotFoundError } from '../domain/persistence';
import type { Versioned } from '../domain/persistence';
import type { Logger } from '../app/logger';

type Entry<T> = { item: T; version: number };
const versioned = <T>(e: Entry<T>): Versioned<T> => ({ item: e.item, version: String(e.version) });

export class MemoryDevices implements DeviceRepo {
  store = new Map<string, Entry<Device>>();
  /** Runs before a replace is applied, to simulate someone else getting in first */
  beforeReplace?: () => void;
  failReplaceWith?: Error;

  seed(...devices: Device[]) { devices.forEach((d) => this.store.set(d.id, { item: d, version: 1 })); return this; }
  statusOf = (id: string) => this.store.get(id)?.item.status;

  async add(device: Device) {
    if (this.store.has(device.id)) throw new DuplicateError('Device', device.id);
    this.seed(device);
  }
  async findAvailable(modelId: string, limit: number) {
    return [...this.store.values()].filter((e) => e.item.modelId === modelId && e.item.status === 'available').slice(0, limit).map(versioned);
  }
  async get(modelId: string, id: string) {
    const e = this.store.get(id);
    return e && e.item.modelId === modelId ? versioned(e) : undefined;
  }
  async replace(device: Device, expectedVersion: string) {
    this.beforeReplace?.();
    if (this.failReplaceWith) throw this.failReplaceWith;
    const e = this.store.get(device.id);
    if (!e) throw new NotFoundError('Device', device.id);
    if (String(e.version) !== expectedVersion) throw new ConcurrencyError('Device', device.id);
    e.item = device; e.version++;
    return String(e.version);
  }
  async countAvailable(modelId: string) {
    return [...this.store.values()].filter((e) => e.item.modelId === modelId && e.item.status === 'available').length;
  }
}

export class MemoryLoans implements LoanRepo {
  store = new Map<string, Entry<Loan>>();
  /** Runs before a replace is applied, to simulate a second staff member clicking at the same time */
  beforeReplace?: () => void;

  seed(...loans: Loan[]) { loans.forEach((l) => this.store.set(l.id, { item: l, version: 1 })); return this; }
  bump(id: string, change: (loan: Loan) => Loan) { const e = this.store.get(id)!; e.item = change(e.item); e.version++; }

  async create(loan: Loan) {
    const clash = [...this.store.values()].some((e) => e.item.id === loan.id || (e.item.studentId === loan.studentId && e.item.idempotencyKey === loan.idempotencyKey));
    if (clash) throw new DuplicateError('Loan', loan.idempotencyKey);
    this.seed(loan);
  }
  async get(studentId: string, id: string) {
    const e = this.store.get(id);
    return e && e.item.studentId === studentId ? versioned(e) : undefined;
  }
  async findByIdempotencyKey(studentId: string, key: string) {
    return [...this.store.values()].find((e) => e.item.studentId === studentId && e.item.idempotencyKey === key)?.item;
  }
  async replace(loan: Loan, expectedVersion: string) {
    this.beforeReplace?.();
    const e = this.store.get(loan.id);
    if (!e) throw new NotFoundError('Loan', loan.id);
    if (String(e.version) !== expectedVersion) throw new ConcurrencyError('Loan', loan.id);
    e.item = loan; e.version++;
    return String(e.version);
  }
  async findById(id: string) { const e = this.store.get(id); return e ? versioned(e) : undefined; }
  async listByStudent(studentId: string) { return [...this.store.values()].map((e) => e.item).filter((l) => l.studentId === studentId); }
  async listActive() { return [...this.store.values()].map((e) => e.item).filter((l) => l.status !== 'returned'); }
}

/** A Logger that remembers every event, for assertions */
export function recordingLog() {
  const events: { level: string; event: string; data?: Record<string, unknown> }[] = [];
  const log: Logger = {
    info: (event, data) => events.push({ level: 'info', event, data }),
    warn: (event, data) => events.push({ level: 'warn', event, data }),
    error: (event, data) => events.push({ level: 'error', event, data }),
  };
  return { events, log, names: () => events.map((e) => e.event) };
}
