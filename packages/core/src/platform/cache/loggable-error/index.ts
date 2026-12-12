import type { LoggableError } from '../types.ts';

const NON_ERROR_NAME = 'NonError';

export function toLoggableError(error: unknown): LoggableError {
  if (!(error instanceof Error)) {
    return { name: NON_ERROR_NAME, message: String(error) };
  }
  const code: unknown = Reflect.get(error, 'code');
  const summary = { name: error.name, message: error.message };
  return typeof code === 'string' ? { ...summary, code } : summary;
}
