import type { Loan } from './loan';
import type { Versioned } from './persistence';

/** Port (how the app stores and retrieves loans) */
export interface LoanRepo {
  /**
   * Stores a new loan. Rejects with DuplicateError if this user has already used
   * the loan's idempotency key (or the id already exists)
   */
  create(loan: Loan): Promise<void>;

  /** Returns one loan with its version, or undefined if there's none */
  get(studentId: string, id: string): Promise<Versioned<Loan> | undefined>;

  /** Returns the loan this user created with this idempotency key if any */
  findByIdempotencyKey(studentId: string, idempotencyKey: string): Promise<Loan | undefined>;

  /**
   * Overwrites a loan only if its stored version = `expectedVersion`
   * (returns the new version, else it rejects with ConcurrencyError or NotFoundError)
   */
  replace(loan: Loan, expectedVersion: string): Promise<string>;

  /** Finds a loan by id alone (staff know the loan, not the student) */
  findById(id: string): Promise<Versioned<Loan> | undefined>;

  /** One student's loans, newest first */
  listByStudent(studentId: string): Promise<Loan[]>;

  /** Every reserved or collected loan, newest first (the staff desk view) */
  listActive(): Promise<Loan[]>;
}
