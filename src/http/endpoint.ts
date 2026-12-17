// HTTP edge shared by every protected endpoint: checks the token and role, times the request,
// writes one summary log line, and turns failures into safe, consistent responses.
// Kept outside src/functions so handlers can be tested without registering a function.
import type { HttpRequest, HttpResponseInit, InvocationContext } from '@azure/functions';
import { AuthError, requireRole } from '../auth/auth';
import type { Authenticate, AuthUser, Role } from '../auth/auth';
import type { Logger } from '../app/logger';
import { DomainValidationError } from '../domain/errors';
import { createFunctionLogger } from './function-logger';
import { correlationIdOf } from './correlation';

export type Reply = { status: number; outcome: string; body: unknown };

export type EndpointSpec<D> = {
  /** Used in log event names: `http.<name>` and `http.<name>.failed` */
  name: string;
  /** The caller needs at least one of these roles */
  roles: readonly Role[];
  /** The message a caller sees on an unexpected failure */
  failureMessage: string;
  authenticate: Authenticate;
  /** Called only after the caller is authorised, so a rejected request never touches storage */
  buildDeps: (log: Logger) => D;
  run: (args: { request: HttpRequest; user: AuthUser; deps: D; log: Logger }) => Promise<Reply>;
};

export const errorBody = (code: string, message: string, issues?: readonly string[]) => ({
  error: { code, message, ...(issues ? { issues } : {}) },
});

// Flattens an error to one line (message + the top of the stack)
const describeError = (error: unknown) =>
  error instanceof Error
    ? {
        errorName: error.name,
        errorMessage: error.message,
        stack: (error.stack ?? '').split('\n').slice(0, 4).map((line) => line.trim()).join(' | '),
      }
    : { errorName: 'NonError', errorMessage: String(error), stack: '' };

export function createEndpoint<D>(spec: EndpointSpec<D>) {
  return async (request: HttpRequest, context: InvocationContext): Promise<HttpResponseInit> => {
    const startedAt = Date.now();
    const correlationId = correlationIdOf(request.headers.get('x-correlation-id'));
    const log = createFunctionLogger(context, { correlationId });
    let user: AuthUser | undefined;

    const finish = (reply: Reply): HttpResponseInit => {
      const data = { status: reply.status, outcome: reply.outcome, durationMs: Date.now() - startedAt, ...(user ? { userId: user.userId } : {}) };
      if (reply.status >= 400) log.warn(`http.${spec.name}`, data);
      else log.info(`http.${spec.name}`, data);
      return {
        status: reply.status,
        jsonBody: reply.body,
        headers: { 'x-correlation-id': correlationId, ...(reply.status === 401 ? { 'WWW-Authenticate': 'Bearer' } : {}) },
      };
    };

    try {
      user = await spec.authenticate(request.headers.get('authorization'));
      requireRole(user, ...spec.roles);
      return finish(await spec.run({ request, user, deps: spec.buildDeps(log), log }));
    } catch (error) {
      if (error instanceof AuthError) {
        log.warn('auth.rejected', { status: error.status, reason: error.reason });
        return finish({ status: error.status, outcome: error.reason, body: errorBody(error.code, error.message) });
      }
      if (error instanceof DomainValidationError) {
        return finish({ status: 400, outcome: 'invalid-request', body: errorBody('invalid_request', 'The request is not valid.', error.issues) });
      }
      // Full detail goes to the log; the caller only gets a safe and consistent error
      log.error(`http.${spec.name}.failed`, { durationMs: Date.now() - startedAt, ...describeError(error) });
      return { status: 500, headers: { 'x-correlation-id': correlationId }, jsonBody: errorBody('internal_error', spec.failureMessage) };
    }
  };
}
