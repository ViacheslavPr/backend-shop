import { z } from 'zod';

export const INT4_MAX = 2147483647;
export const INT4_MIN = -INT4_MAX - 1;

export const Int4 = z.int().min(0).max(INT4_MAX);
export const PositiveInt4 = z.int().min(1).max(INT4_MAX);
export const IsoDateTime = z.iso
  .datetime()
  .meta({ description: 'UTC date-time in ISO 8601, always ending in Z', examples: ['2026-12-13T10:15:30.000Z'] });
