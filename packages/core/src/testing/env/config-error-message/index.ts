import { expect } from 'vitest';
import { ConfigError } from '../../../platform/process/env/config-error/index.ts';

/** Runs `run`, asserts it throws a ConfigError and returns its message. */
export function configErrorMessage(run: () => unknown): string {
  try {
    run();
  } catch (error: unknown) {
    expect(error).toBeInstanceOf(ConfigError);
    return error instanceof Error ? error.message : '';
  }
  throw new Error('expected a ConfigError, but nothing was thrown');
}
