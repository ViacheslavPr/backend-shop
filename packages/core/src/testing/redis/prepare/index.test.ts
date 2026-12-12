import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { TEST_PROCESS_WAIT_MS, TEST_RACE_MS, freePort } from '@orders/core/testing';

const run = promisify(execFile);
const prepareModule = fileURLToPath(new URL('./index.ts', import.meta.url));

describe('prepareTestRedis', () => {
  it('fails fast with a clear message when Redis is unreachable', async () => {
    // Arrange: TEST_REDIS_URL already in the environment wins over .env
    const port = await freePort();
    const script = `import(${JSON.stringify(prepareModule)}).then((m) => m.prepareTestRedis()).then(() => process.exit(0), (e) => { console.error(String(e instanceof Error ? e.message : e)); process.exit(1); })`;
    const startedAt = performance.now();

    // Act
    const outcome = await run(process.execPath, ['-e', script], {
      env: { ...process.env, TEST_REDIS_URL: `redis://127.0.0.1:${port}/15` },
      timeout: TEST_PROCESS_WAIT_MS,
    }).then(
      () => ({ code: 0, stderr: '' }),
      (error: unknown) => ({
        code: typeof error === 'object' && error !== null ? Reflect.get(error, 'code') : undefined,
        stderr: typeof error === 'object' && error !== null ? String(Reflect.get(error, 'stderr')) : '',
      }),
    );
    const elapsedMs = performance.now() - startedAt;

    // Assert
    expect(outcome.code).toBe(1);
    expect(outcome.stderr).toMatch(/redis/i);
    expect(outcome.stderr).toContain(`127.0.0.1:${port}`);
    expect(elapsedMs).toBeLessThan(TEST_RACE_MS);
  });
});
