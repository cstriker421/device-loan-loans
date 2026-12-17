// The id that ties one user action together across the web app, Catalogue and Loan logs.
// A caller's id is kept only if it is short and plain, so it is safe to log; otherwise a new one is made.
import { randomUUID } from 'node:crypto';

const SAFE_ID = /^[A-Za-z0-9._-]{1,64}$/;

export const correlationIdOf = (header: string | null | undefined): string =>
  header && SAFE_ID.test(header) ? header : randomUUID();
