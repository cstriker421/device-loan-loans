// Turns the app's Logger port into Azure Functions logging
// one structured JSON line per event, so each one stays a single row in log analytics

import type { InvocationContext } from '@azure/functions';
import type { LogData, Logger } from '../app/logger';

/** `base` fields (e.g. the correlation id) are added to every line */
export function createFunctionLogger(context: InvocationContext, base: LogData = {}): Logger {
  const line = (event: string, data?: LogData) => JSON.stringify({ event, ...data, ...base });
  return {
    info: (event, data) => context.info(line(event, data)),
    warn: (event, data) => context.warn(line(event, data)),
    error: (event, data) => context.error(line(event, data)),
  };
}
