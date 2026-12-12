import { z } from 'zod';
import { baseEnvShape } from '../../../platform/process/env/env-schemas/index.ts';
import { parseEnv } from '../../../platform/process/env/parse-env/index.ts';
import type { TestEnv } from '../../types.ts';

export const BASE_DEFAULT_PORT = 3000;
const BaseSchema = z.object(baseEnvShape(BASE_DEFAULT_PORT));

/** Parses `env` with the base service schema (default port BASE_DEFAULT_PORT). */
export function parseBase(env: TestEnv): z.output<typeof BaseSchema> {
  return parseEnv(BaseSchema, env);
}
