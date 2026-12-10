// App layer: staff see every active loan (to hand devices over and take them back); students see their own
import type { Loan } from '../domain/loan';
import type { LoanRepo } from '../domain/loan-repo';

export const listLoans = (loans: LoanRepo, caller: { userId: string; isStaff: boolean }): Promise<Loan[]> =>
  caller.isStaff ? loans.listActive() : loans.listByStudent(caller.userId);
