import { describe, expect, it } from 'vitest';
import { SERVICE_NAME, STARTED_MESSAGE } from './index.ts';

describe('the worker service names', () => {
  it('logs as service "worker" and announces the started loop with "worker started"', () => {
    expect([SERVICE_NAME, STARTED_MESSAGE]).toEqual(['worker', 'worker started']);
  });
});
