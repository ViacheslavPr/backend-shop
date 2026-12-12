import { describe, expect, it } from 'vitest';
import { EXIT_FAILURE, EXIT_SUCCESS } from './index.ts';

describe('exit codes', () => {
  it('a clean stop exits 0 and any failure exits 1', () => {
    expect({ EXIT_SUCCESS, EXIT_FAILURE }).toEqual({ EXIT_SUCCESS: 0, EXIT_FAILURE: 1 });
  });
});
