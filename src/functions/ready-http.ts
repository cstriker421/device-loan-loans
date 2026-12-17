// Readiness: answers 200 only when both containers can be reached with the app's own identity.
// /health says the process is up; /ready says it can do its job. Used by the post-deploy smoke test.
import { app } from '@azure/functions';
import { getDeviceRepo, getLoanRepo } from '../config/appServices';

const TIMEOUT_MS = 5000;
const PROBE = 'ready-check'; // a partition that holds nothing, so each probe is one tiny query

app.http('ready-http', {
  methods: ['GET'],
  authLevel: 'anonymous',
  route: 'ready',
  handler: async (_request, context) => {
    const startedAt = Date.now();
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        Promise.all([getDeviceRepo().countAvailable(PROBE), getLoanRepo().listByStudent(PROBE)]),
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`no answer within ${TIMEOUT_MS} ms`)), TIMEOUT_MS); }),
      ]);
      return { status: 200, jsonBody: { status: 'ready', service: 'loan-service' } };
    } catch (error) {
      // The cause goes to the log only; callers learn just that the service is not ready
      context.warn(JSON.stringify({ event: 'ready.failed', durationMs: Date.now() - startedAt, reason: error instanceof Error ? error.message : String(error) }));
      return { status: 503, jsonBody: { status: 'not-ready', service: 'loan-service' } };
    } finally {
      clearTimeout(timer);
    }
  },
});
