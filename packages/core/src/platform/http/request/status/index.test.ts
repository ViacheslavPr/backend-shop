import { STATUS_CODES } from 'node:http';
import { describe, expect, it } from 'vitest';
import {
  BAD_REQUEST,
  CLIENT_ERROR_MIN_STATUS,
  CONFLICT,
  CREATED,
  INTERNAL_SERVER_ERROR,
  NOT_FOUND,
  NO_CONTENT,
  OK,
  SERVER_ERROR_MIN_STATUS,
  UNAUTHORIZED,
  UNPROCESSABLE_ENTITY,
} from './index.ts';

describe('named statuses', () => {
  it('each is the code whose reason phrase in node:http STATUS_CODES matches its name', () => {
    const named = {
      OK,
      CREATED,
      NO_CONTENT,
      BAD_REQUEST,
      UNAUTHORIZED,
      NOT_FOUND,
      CONFLICT,
      UNPROCESSABLE_ENTITY,
      INTERNAL_SERVER_ERROR,
    };

    expect(Object.fromEntries(Object.entries(named).map(([name, status]) => [name, STATUS_CODES[status]]))).toEqual({
      OK: 'OK',
      CREATED: 'Created',
      NO_CONTENT: 'No Content',
      BAD_REQUEST: 'Bad Request',
      UNAUTHORIZED: 'Unauthorized',
      NOT_FOUND: 'Not Found',
      CONFLICT: 'Conflict',
      UNPROCESSABLE_ENTITY: 'Unprocessable Entity',
      INTERNAL_SERVER_ERROR: 'Internal Server Error',
    });
  });
});

describe('CLIENT_ERROR_MIN_STATUS', () => {
  it('is 400, the first status of the client error class', () => {
    expect(CLIENT_ERROR_MIN_STATUS).toBe(400);
  });
});

describe('SERVER_ERROR_MIN_STATUS', () => {
  it('is 500, the first status of the server error class', () => {
    expect(SERVER_ERROR_MIN_STATUS).toBe(500);
  });
});
