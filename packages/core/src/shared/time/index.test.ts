import { describe, expect, it } from 'vitest';
import {
  HOURS_PER_DAY,
  MS_PER_DAY,
  MS_PER_HOUR,
  MS_PER_MINUTE,
  MS_PER_SECOND,
  SECONDS_PER_DAY,
  SECONDS_PER_HOUR,
} from './index.ts';

describe('time units', () => {
  it('match the calendar: 1000 ms a second, 60000 ms a minute, 3600 s an hour, 86400 s a day, 24 hours a day', () => {
    expect([MS_PER_SECOND, MS_PER_MINUTE, SECONDS_PER_HOUR, SECONDS_PER_DAY, HOURS_PER_DAY]).toEqual([
      1000, 60_000, 3600, 86_400, 24,
    ]);
  });

  it('agree with each other: a day in ms is a day in seconds times ms per second', () => {
    expect(MS_PER_DAY).toBe(SECONDS_PER_DAY * MS_PER_SECOND);
    expect(SECONDS_PER_DAY / SECONDS_PER_HOUR).toBe(HOURS_PER_DAY);
  });

  it('agree with each other: an hour in ms is an hour in seconds times ms per second, 60 minutes, a 24th of a day', () => {
    expect(MS_PER_HOUR).toBe(SECONDS_PER_HOUR * MS_PER_SECOND);
    expect(MS_PER_HOUR / MS_PER_MINUTE).toBe(60);
    expect(MS_PER_DAY).toBe(HOURS_PER_DAY * MS_PER_HOUR);
  });
});
