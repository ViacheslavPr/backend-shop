import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { EVENT_VERSION } from '@orders/contracts';
import { LEVEL_DEBUG, fixedUuid, stableLogLine, truncateAll, waitForRedisReady } from '@orders/core/testing';
import { buildTestWorker } from '../../../../testing/build-test-worker/index.ts';
import { insertRawEvent } from '../../../../testing/outbox-rows/index.ts';
import { flushRedis } from '../../../../testing/redis/index.ts';
import { BATCH_FINISHED_MESSAGE, processBatch } from '../index.ts';

const worker = buildTestWorker({ logLevel: 'debug' });

function batchLines(): unknown[] {
  return worker
    .logLines()
    .filter((line) => line.msg === BATCH_FINISHED_MESSAGE)
    .map(stableLogLine);
}

beforeAll(async () => {
  await waitForRedisReady(worker.redis);
});

afterAll(async () => {
  await worker.close();
});

beforeEach(async () => {
  await truncateAll();
  await flushRedis(worker.redis);
  worker.rawLines.length = 0;
});

describe('processBatch finish line', () => {
  it('a batch that claimed events logs claimed, processed, failed and durationMs at debug, with no request id', async () => {
    // Arrange: two good events from two requests and one with an unsupported version
    await insertRawEvent({ id: fixedUuid(1), type: 'product.created', payload: { productId: 1 }, requestId: 'req-1' });
    await insertRawEvent({ id: fixedUuid(2), type: 'product.created', payload: { productId: 2 }, requestId: 'req-2' });
    await insertRawEvent({
      id: fixedUuid(3),
      type: 'product.created',
      version: EVENT_VERSION + 1,
      payload: { productId: 3 },
    });

    // Act
    const result = await processBatch(worker.deps, worker.settings);

    // Assert
    expect(result).toEqual({ claimed: 3, failed: 1 });
    expect(batchLines()).toEqual([
      {
        level: LEVEL_DEBUG,
        service: 'worker-test',
        claimed: 3,
        processed: 2,
        failed: 1,
        durationMs: expect.any(Number),
        msg: BATCH_FINISHED_MESSAGE,
      },
    ]);
  });

  it('an empty poll writes no finish line, so an idle worker stays quiet at debug', async () => {
    // Act
    const result = await processBatch(worker.deps, worker.settings);

    // Assert
    expect(result).toEqual({ claimed: 0, failed: 0 });
    expect(worker.rawLines).toEqual([]);
  });
});
