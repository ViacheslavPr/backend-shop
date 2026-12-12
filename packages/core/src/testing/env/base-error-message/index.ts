import type { TestEnv } from '../../types.ts';
import { configErrorMessage } from '../config-error-message/index.ts';
import { parseBase } from '../parse-base/index.ts';

/** The ConfigError message `parseBase(env)` throws; fails the test if it does not throw. */
export function baseErrorMessage(env: TestEnv): string {
  return configErrorMessage(() => parseBase(env));
}
