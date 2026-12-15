import { db } from '../../../../platform/db/index.ts';
import { createLogger } from '../../../../platform/logger/create-logger/index.ts';
import { currentRequestId } from '../../../../platform/logger/log-context/index.ts';
export const repository = [db, createLogger, currentRequestId];
