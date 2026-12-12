import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { startServiceProcess } from './index.ts';
import { EXIT_FAILURE, EXIT_SUCCESS } from '../../../platform/process/lifecycle/exit-codes/index.ts';
import { INVALID_ENV_HEADER } from '../../../platform/process/env/parse-env/index.ts';

const FIXTURE_DIR = fileURLToPath(new URL('../fixtures/service/', import.meta.url));

describe('startServiceProcess', () => {
  it('runs node src/server.ts in cwd with exactly the given env and exposes output() and exited', async () => {
    const running = startServiceProcess({ cwd: FIXTURE_DIR, env: { PORT: '0' } });

    const exit = await running.exited;

    expect(exit).toEqual({ code: EXIT_FAILURE, signal: null });
    expect(running.output()).toContain(INVALID_ENV_HEADER);
    expect(running.output()).toContain('DATABASE_URL');
    expect(running.output()).toContain('PORT');
  });

  it('does not inherit the parent environment: a parent secret is invisible to the child', async () => {
    const previous = process.env['DATABASE_URL'];
    process.env['DATABASE_URL'] = 'postgresql://u:p@127.0.0.1:5433/inherited';
    try {
      const running = startServiceProcess({ cwd: FIXTURE_DIR, env: {} });

      await running.exited;

      expect(running.output()).toContain('DATABASE_URL: Invalid input: expected string, received undefined');
    } finally {
      if (previous === undefined) delete process.env['DATABASE_URL'];
      else process.env['DATABASE_URL'] = previous;
    }
  });

  it('runs the script given by entry instead of src/server.ts', async () => {
    const running = startServiceProcess({ cwd: FIXTURE_DIR, env: {}, entry: 'src/main.ts' });

    const exit = await running.exited;

    expect(exit).toEqual({ code: EXIT_SUCCESS, signal: null });
    expect(running.output()).toContain('fixture main DATABASE_URL,LOG_LEVEL,SHUTDOWN_TIMEOUT_MS');
    expect(running.output()).not.toContain(INVALID_ENV_HEADER);
  });

  it('reports a missing entry script as a failed process, not a silent success', async () => {
    const running = startServiceProcess({ cwd: FIXTURE_DIR, env: {}, entry: 'src/absent.ts' });

    const exit = await running.exited;

    expect(exit.code).not.toBe(0);
    expect(running.output()).toContain('absent.ts');
  });
});
