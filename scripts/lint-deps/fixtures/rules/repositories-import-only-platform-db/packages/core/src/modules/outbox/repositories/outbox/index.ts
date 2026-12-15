import { db } from '../../../../platform/db/index.ts';
import { currentRequestId } from '../../../../platform/logger/log-context/index.ts';
export const repository = [db, currentRequestId];
