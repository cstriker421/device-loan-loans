// App layer: available units per model, for the Catalogue Service's availability view
import { DomainValidationError } from '../domain/errors';
import type { DeviceRepo } from '../domain/device-repo';

const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_MODELS = 50; // one query per model, so the list is bounded

export async function countAvailable(devices: DeviceRepo, modelIds: readonly string[]): Promise<Record<string, number>> {
  const ids = [...new Set(modelIds)];
  const issues: string[] = [];
  if (ids.length === 0 || ids.length > MAX_MODELS) issues.push(`modelIds must list 1 to ${MAX_MODELS} models`);
  if (ids.some((id) => !ID_PATTERN.test(id))) issues.push('each modelId must be 1-64 characters, letters, digits, "-" or "_"');
  if (issues.length > 0) throw new DomainValidationError(issues);

  const counts = await Promise.all(ids.map((id) => devices.countAvailable(id)));
  return Object.fromEntries(ids.map((id, i) => [id, counts[i]]));
}
