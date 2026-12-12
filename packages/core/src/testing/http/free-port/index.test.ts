import { createServer } from 'node:net';
import { describe, expect, it } from 'vitest';
import { freePort } from './index.ts';

describe('freePort', () => {
  it('returns a bindable port in the valid range', async () => {
    const port = await freePort();

    const server = createServer();
    await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
    await new Promise<void>((resolve) => server.close(() => resolve()));
    expect(Number.isInteger(port)).toBe(true);
    expect(port).toBeGreaterThanOrEqual(1);
    expect(port).toBeLessThanOrEqual(65_535);
  });
});
