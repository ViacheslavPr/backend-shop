// Time units: the one source of every seconds/milliseconds conversion. Each is a product of literals, not of the
// others, so the constants guard (seams/constants) recognises a copy by its value; index.test.ts proves they agree.
export const MS_PER_SECOND = 1_000;
export const MS_PER_MINUTE = 60 * 1_000;
export const MS_PER_HOUR = 60 * 60 * 1_000;
export const SECONDS_PER_HOUR = 60 * 60;
export const SECONDS_PER_DAY = 24 * 60 * 60;
export const HOURS_PER_DAY = 24;
export const MS_PER_DAY = 24 * 60 * 60 * 1_000;
