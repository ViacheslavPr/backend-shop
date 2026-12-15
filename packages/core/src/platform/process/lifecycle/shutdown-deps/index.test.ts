import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildShutdownDeps, createShutdownHandler } from '../../../../http.ts';
import type { ShutdownApp, ShutdownClients } from '../../../../http.ts';
import { EXIT_FAILURE, EXIT_SUCCESS } from '../exit-codes/index.ts';
import { CACHE_DISCONNECT_FAILED_MESSAGE, DATABASE_DISCONNECT_FAILED_MESSAGE } from '../shutdown/index.ts';

const TIMEOUT_MS = 1234;

interface Recorded {
  readonly events: string[];
  readonly errors: (readonly [string, unknown])[];
  readonly app: ShutdownApp;
  readonly clients: ShutdownClients;
}

interface ClientBehavior {
  readonly redisDisconnect: () => void;
  readonly prismaDisconnect: () => Promise<void>;
}

const OK: ClientBehavior = { redisDisconnect: () => undefined, prismaDisconnect: async () => undefined };

function record(behavior: Partial<ClientBehavior>): Recorded {
  const { redisDisconnect, prismaDisconnect } = { ...OK, ...behavior };
  const events: string[] = [];
  const errors: (readonly [string, unknown])[] = [];
  const app = {
    log: {
      info: vi.fn<ShutdownApp['log']['info']>(),
      error: (context: object, message: string): void => {
        errors.push([message, 'err' in context && context.err instanceof Error ? context.err.message : context]);
      },
    },
    close: async (): Promise<void> => {
      events.push('app.close');
    },
  };
  const clients = {
    redis: {
      disconnect: (): void => {
        events.push('redis.disconnect');
        redisDisconnect();
      },
    },
    prisma: {
      $disconnect: async (): Promise<void> => {
        events.push('prisma.$disconnect');
        await prismaDisconnect();
      },
    },
  };
  return { events, errors, app, clients };
}

describe('buildShutdownDeps', () => {
  it('passes the timeout and the app logger through', () => {
    const { app, clients } = record({});

    const deps = buildShutdownDeps(app, clients, TIMEOUT_MS);

    expect(deps.timeoutMs).toBe(TIMEOUT_MS);
    expect(deps.log).toBe(app.log);
  });

  it('closes the app through closeApp and touches no client', async () => {
    const { app, clients, events } = record({});

    await buildShutdownDeps(app, clients, TIMEOUT_MS).closeApp();

    expect(events).toEqual(['app.close']);
  });

  it('disconnectCache disconnects Redis only', async () => {
    const { app, clients, events } = record({});

    await buildShutdownDeps(app, clients, TIMEOUT_MS).disconnectCache();

    expect(events).toEqual(['redis.disconnect']);
  });

  it('disconnectDatabase disconnects prisma only', async () => {
    const { app, clients, events } = record({});

    await buildShutdownDeps(app, clients, TIMEOUT_MS).disconnectDatabase();

    expect(events).toEqual(['prisma.$disconnect']);
  });

  it('disconnectCache surfaces the Redis error unchanged', async () => {
    const failure = new Error('redis down');
    const { app, clients } = record({
      redisDisconnect: () => {
        throw failure;
      },
    });
    const deps = buildShutdownDeps(app, clients, TIMEOUT_MS);

    await expect(async () => deps.disconnectCache()).rejects.toBe(failure);
  });

  it('disconnectDatabase surfaces the prisma error unchanged', async () => {
    const failure = new Error('prisma down');
    const { app, clients } = record({ prismaDisconnect: () => Promise.reject(failure) });

    await expect(buildShutdownDeps(app, clients, TIMEOUT_MS).disconnectDatabase()).rejects.toBe(failure);
  });
});

// The real deps through the real handler; only process.exit is replaced.
describe('buildShutdownDeps with createShutdownHandler', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function shutdownWith(recorded: Recorded): { readonly run: () => Promise<void>; readonly exitCodes: number[] } {
    const exitCodes: number[] = [];
    const deps = {
      ...buildShutdownDeps(recorded.app, recorded.clients, TIMEOUT_MS),
      exit: (code: number) => void exitCodes.push(code),
    };
    return { run: () => createShutdownHandler(deps)('SIGTERM'), exitCodes };
  }

  it('closes the app, disconnects Redis, then prisma, and exits 0', async () => {
    const recorded = record({});
    const shutdown = shutdownWith(recorded);

    await shutdown.run();

    expect(recorded.events).toEqual(['app.close', 'redis.disconnect', 'prisma.$disconnect']);
    expect(recorded.errors).toEqual([]);
    expect(shutdown.exitCodes).toEqual([EXIT_SUCCESS]);
  });

  it('still disconnects prisma when Redis throws, logs the cache failure and exits 1', async () => {
    const recorded = record({
      redisDisconnect: () => {
        throw new Error('redis down');
      },
    });
    const shutdown = shutdownWith(recorded);

    await shutdown.run();

    expect(recorded.events).toEqual(['app.close', 'redis.disconnect', 'prisma.$disconnect']);
    expect(recorded.errors).toEqual([[CACHE_DISCONNECT_FAILED_MESSAGE, 'redis down']]);
    expect(shutdown.exitCodes).toEqual([EXIT_FAILURE]);
  });

  it('logs the prisma failure as a database failure and exits 1 when Redis succeeded', async () => {
    const recorded = record({ prismaDisconnect: () => Promise.reject(new Error('prisma down')) });
    const shutdown = shutdownWith(recorded);

    await shutdown.run();

    expect(recorded.events).toEqual(['app.close', 'redis.disconnect', 'prisma.$disconnect']);
    expect(recorded.errors).toEqual([[DATABASE_DISCONNECT_FAILED_MESSAGE, 'prisma down']]);
    expect(shutdown.exitCodes).toEqual([EXIT_FAILURE]);
  });

  it('logs both failures separately and exits 1 once when Redis and prisma both fail', async () => {
    const recorded = record({
      redisDisconnect: () => {
        throw new Error('redis down');
      },
      prismaDisconnect: () => Promise.reject(new Error('prisma down')),
    });
    const shutdown = shutdownWith(recorded);

    await shutdown.run();

    expect(recorded.errors).toEqual([
      [CACHE_DISCONNECT_FAILED_MESSAGE, 'redis down'],
      [DATABASE_DISCONNECT_FAILED_MESSAGE, 'prisma down'],
    ]);
    expect(shutdown.exitCodes).toEqual([EXIT_FAILURE]);
  });
});
