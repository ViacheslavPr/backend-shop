import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { RequestValidationError } from '../../errors/request-validation-error/index.ts';
import { parseRequest } from '../../../../http.ts';

const Schema = z.object({ qty: z.coerce.number().int().min(1), tag: z.string().optional() });

function catchError(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  return undefined;
}

describe('parseRequest', () => {
  it('returns the schema output (transforms applied), not the input', () => {
    expect(parseRequest(Schema, { qty: '3' })).toEqual({ qty: 3 });
  });

  it('throws RequestValidationError carrying the exact issues of a failed parse', () => {
    const error = catchError(() => parseRequest(Schema, { qty: '0', tag: 5 }));

    expect(error).toBeInstanceOf(RequestValidationError);
    expect(error).toBeInstanceOf(Error);
    expect(error).toMatchObject({
      issues: [
        { path: ['qty'], message: 'Too small: expected number to be >=1' },
        { path: ['tag'], message: 'Invalid input: expected string, received number' },
      ],
    });
  });

  it('throws on non-object input too', () => {
    const error = catchError(() => parseRequest(Schema, undefined));

    expect(error).toBeInstanceOf(RequestValidationError);
    expect(error).toMatchObject({
      issues: [{ path: [], message: 'Invalid input: expected object, received undefined' }],
    });
  });

  it('accepts the last valid value (qty 1)', () => {
    expect(parseRequest(Schema, { qty: 1 })).toEqual({ qty: 1 });
  });
});
