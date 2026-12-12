import { levels } from 'pino';
import { describe, expect, it } from 'vitest';
import { LEVEL_ERROR, LEVEL_INFO, LEVEL_WARN } from './index.ts';

describe('log levels', () => {
  it('are pino\'s own numbers for info, warn and error', () => {
    expect({ info: LEVEL_INFO, warn: LEVEL_WARN, error: LEVEL_ERROR }).toEqual({
      info: levels.values['info'],
      warn: levels.values['warn'],
      error: levels.values['error'],
    });
  });
});
