import { afterEach, describe, expect, it } from 'vitest';
import { REQUEST_ID_LOG_KEY, createLogger, runWithLogContext } from '../../../../index.ts';
import { LEVEL_WARN, createLogSink, stableLogLine } from '../../../../testing/http/index.ts';
import { testDatabaseUrl } from '../../../../testing/db/truncate/index.ts';
import { MS_PER_SECOND } from '../../../../shared/time/index.ts';
import type { PrismaClient } from '../../../../../generated/prisma/client.ts';
import type { LogSink } from '../../../../testing/types.ts';
import { rejectionOf } from '../../../../testing/rejection-of/index.ts';
import { MAX_SLOW_THRESHOLD_MS } from '../../../process/env/env-schemas/index.ts';
import { isStatementTimeout } from '../../db-unavailable/index.ts';
import type { CreatePrismaClientOptions } from '../../types.ts';
import { SLOW_QUERY_MESSAGE } from '../../slow-query/index.ts';
import { createPrismaClient } from '../index.ts';

// Seam: a client created with slowQueries writes one warn line per statement that ran longer than the threshold, with
// the SQL text and its duration, never the bound parameters; the line carries the request id of the caller.

const THRESHOLD_MS = 100;
/** pg_sleep of twice the threshold: slow by a margin no scheduler jitter closes. */
const SLEEP_SECONDS = (2 * THRESHOLD_MS) / MS_PER_SECOND;
const PARAMETER_MARKER = 'parameter-value-never-logged';
/** The highest threshold the env allows: no statement in a test takes that long, so nothing can be logged. */
const NEVER_SLOW_MS = MAX_SLOW_THRESHOLD_MS;
/** A statement timeout between the threshold and the sleep: the sleep is cancelled after it has become slow. */
const STATEMENT_TIMEOUT_PAST_THRESHOLD_MS = (3 * THRESHOLD_MS) / 2;

const clients: PrismaClient[] = [];

afterEach(async () => {
  await Promise.all(clients.splice(0).map(async (client) => client.$disconnect()));
});

function slowQueryClient(
  sink: LogSink,
  thresholdMs: number = THRESHOLD_MS,
  options: CreatePrismaClientOptions = {},
): PrismaClient {
  const log = createLogger({ service: 'db-test', level: 'info', destination: sink.destination });
  const client = createPrismaClient(testDatabaseUrl, { ...options, slowQueries: { log, thresholdMs } });
  clients.push(client);
  return client;
}

describe('createPrismaClient slowQueries', () => {
  it('logs a statement over the threshold at warn with durationMs and the SQL text, without its parameters', async () => {
    // Arrange
    const sink = createLogSink();
    const prisma = slowQueryClient(sink);

    // Act
    await runWithLogContext(
      { [REQUEST_ID_LOG_KEY]: 'req-slow' },
      async () => prisma.$queryRaw`SELECT pg_sleep(${SLEEP_SECONDS})::text, ${PARAMETER_MARKER}::text AS marker`,
    );

    // Assert
    const lines = sink.logLines();
    expect(lines.map(stableLogLine)).toEqual([
      {
        level: LEVEL_WARN,
        service: 'db-test',
        [REQUEST_ID_LOG_KEY]: 'req-slow',
        durationMs: expect.any(Number),
        query: 'SELECT pg_sleep($1)::text, $2::text AS marker',
        msg: SLOW_QUERY_MESSAGE,
      },
    ]);
    expect(lines[0]?.['durationMs']).toBeGreaterThanOrEqual(2 * THRESHOLD_MS);
    expect(JSON.stringify(lines)).not.toContain(PARAMETER_MARKER);
  });

  it('a slow statement inside an interactive transaction (every write path, the worker batch) carries the id too', async () => {
    // Arrange
    const sink = createLogSink();
    const prisma = slowQueryClient(sink);

    // Act
    await runWithLogContext({ [REQUEST_ID_LOG_KEY]: 'req-slow-tx' }, async () =>
      prisma.$transaction(async (tx) => {
        await tx.product.findMany();
        return tx.$queryRaw`SELECT pg_sleep(${SLEEP_SECONDS})::text`;
      }),
    );

    // Assert
    expect(sink.logLines().map(stableLogLine)).toEqual([
      {
        level: LEVEL_WARN,
        service: 'db-test',
        [REQUEST_ID_LOG_KEY]: 'req-slow-tx',
        durationMs: expect.any(Number),
        query: 'SELECT pg_sleep($1)::text',
        msg: SLOW_QUERY_MESSAGE,
      },
    ]);
  });

  it('statements under the threshold write nothing', async () => {
    // Arrange
    const sink = createLogSink();
    const prisma = slowQueryClient(sink, NEVER_SLOW_MS);

    // Act
    await prisma.$queryRaw`SELECT 1`;
    await prisma.product.findMany();

    // Assert
    expect(sink.logLines()).toEqual([]);
  });

  it('a statement cancelled by the statement timeout logs no slow line: Prisma reports only statements that succeed', async () => {
    // Arrange
    const sink = createLogSink();
    const prisma = slowQueryClient(sink, THRESHOLD_MS, { statementTimeoutMs: STATEMENT_TIMEOUT_PAST_THRESHOLD_MS });

    // Act
    const error = await rejectionOf(prisma.$queryRaw`SELECT pg_sleep(${SLEEP_SECONDS})::text`);

    // Assert
    expect(isStatementTimeout(error)).toBe(true);
    expect(sink.logLines()).toEqual([]);
  });
});
