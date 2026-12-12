import { SECONDS_PER_HOUR } from '@orders/core/testing';

/** Retention the cleanup tests run with. */
export const TEST_RETENTION_HOURS = 1;
// Far enough from the retention edge that the time between arranging and deleting cannot move a row across it.
const EDGE_MARGIN_SECONDS = 60;
const RETENTION_SECONDS = TEST_RETENTION_HOURS * SECONDS_PER_HOUR;
/** Age of a processed event the cleanup must delete. */
export const EXPIRED_AGE_SECONDS = RETENTION_SECONDS + EDGE_MARGIN_SECONDS;
/** Age of a processed event the cleanup must keep. */
export const KEPT_AGE_SECONDS = RETENTION_SECONDS - EDGE_MARGIN_SECONDS;
