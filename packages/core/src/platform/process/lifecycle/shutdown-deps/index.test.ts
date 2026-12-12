import { describe, expect, it, vi } from 'vitest';
import { buildShutdownDeps } from '../../../../http.ts';
import type { ShutdownApp, ShutdownClients } from '../../../../http.ts';

const TIMEOUT_MS = 1234;

interface Recorded {
  readonly events: string[];
  readonly app: ShutdownApp;
  readonly clients: ShutdownClients;
}

function record(prismaDisconnect: () => Promise<void>): Recorded {
  const events: string[] = [];
  const app = {
    log: { info: vi.fn(), error: vi.fn() },
    close: async (): Promise<void> => {
      events.push('app.close');
    },
  };
  const clients = {
    redis: { disconnect: (): void => void events.push('redis.disconnect') },
    prisma: {
      $disconnect: async (): Promise<void> => {
        events.push('prisma.$disconnect');
        await prismaDisconnect();
      },
    },
  };
  return { events, app, clients };
}

describe('buildShutdownDeps', () => {
  it('passes the timeout and the app logger through', () => {
    const { app, clients } = record(async () => undefined);

    const deps = buildShutdownDeps(app, clients, TIMEOUT_MS);

    expect(deps.timeoutMs).toBe(TIMEOUT_MS);
    expect(deps.log).toBe(app.log);
  });

  it('closes the app through closeApp', async () => {
    const { app, clients, events } = record(async () => undefined);

    await buildShutdownDeps(app, clients, TIMEOUT_MS).closeApp();

    expect(events).toEqual(['app.close']);
  });

  it('disconnects Redis first, then prisma', async () => {
    const { app, clients, events } = record(async () => undefined);

    await buildShutdownDeps(app, clients, TIMEOUT_MS).disconnect();

    expect(events).toEqual(['redis.disconnect', 'prisma.$disconnect']);
  });

  it('still disconnects Redis when prisma fails, and surfaces the prisma error', async () => {
    const failure = new Error('prisma down');
    const { app, clients, events } = record(() => Promise.reject(failure));

    await expect(buildShutdownDeps(app, clients, TIMEOUT_MS).disconnect()).rejects.toBe(failure);

    expect(events).toEqual(['redis.disconnect', 'prisma.$disconnect']);
  });
});
