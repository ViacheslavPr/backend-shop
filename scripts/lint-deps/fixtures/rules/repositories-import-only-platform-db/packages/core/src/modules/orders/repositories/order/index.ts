import { db } from '../../../../platform/db/index.ts';
import { cache } from '../../../../platform/cache/index.ts';
import { http } from '../../../../platform/http/index.ts';
import { createLogger } from '../../../../platform/logger/create-logger/index.ts';
import { currentRequestId } from '../../../../platform/logger/log-context/index.ts';
import { order } from '../../entities/order/index.ts';
export const repository = [db, cache, http, createLogger, currentRequestId, order];
