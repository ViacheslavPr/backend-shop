import { describe, expect, it } from 'vitest';
import { assertConnectedTo, resolveTestDatabaseName, UnsafeTestDatabaseError } from './index.ts';

function thrownBy(act: () => unknown): unknown {
  try {
    act();
  } catch (error: unknown) {
    return error;
  }
  throw new Error('Expected the guard to throw, but it returned normally');
}

const DEV_URL = 'postgresql://orders:orders@localhost:5433/orders';

describe('test database guard: TEST_DATABASE_URL vs DATABASE_URL', () => {
  it.each([
    {
      title: 'the configured test DB',
      testUrl: 'postgresql://orders:orders@localhost:5433/orders_test',
      expected: 'orders_test',
    },
    { title: 'shortest valid suffix', testUrl: 'postgresql://orders:orders@localhost:5433/x_test', expected: 'x_test' },
    {
      title: 'query string ignored',
      testUrl: 'postgresql://orders:orders@localhost:5433/orders_test?sslmode=disable',
      expected: 'orders_test',
    },
  ])('accepts $title and returns its name', ({ testUrl, expected }) => {
    // Act
    const name = resolveTestDatabaseName(testUrl, DEV_URL);

    // Assert
    expect(name).toBe(expected);
  });

  it('accepts a test URL when DATABASE_URL is not set', () => {
    // Act
    const name = resolveTestDatabaseName('postgresql://orders:orders@localhost:5433/orders_test', undefined);

    // Assert
    expect(name).toBe('orders_test');
  });

  it.each([
    {
      title: 'the dev DB spelled with another host (127.0.0.1)',
      testUrl: 'postgresql://orders:orders@127.0.0.1:5433/orders',
      devUrl: DEV_URL,
      message: 'TEST_DATABASE_URL points at database "orders", whose name does not end with "_test"',
    },
    {
      title: 'a name that only contains "_test" (orders_testing)',
      testUrl: 'postgresql://orders:orders@localhost:5433/orders_testing',
      devUrl: DEV_URL,
      message: 'TEST_DATABASE_URL points at database "orders_testing", whose name does not end with "_test"',
    },
    {
      title: 'the same _test name as DATABASE_URL on a different host',
      testUrl: 'postgresql://orders:orders@127.0.0.1:5433/orders_test',
      devUrl: 'postgresql://orders:orders@localhost:5433/orders_test',
      message: 'TEST_DATABASE_URL and DATABASE_URL point at the same database name "orders_test"',
    },
    {
      title: 'a URL without database name',
      testUrl: 'postgresql://orders:orders@localhost:5433',
      devUrl: DEV_URL,
      message: 'TEST_DATABASE_URL has no database name',
    },
    {
      title: 'an unparseable URL',
      testUrl: 'not a url',
      devUrl: DEV_URL,
      message: 'TEST_DATABASE_URL is not a valid URL',
    },
  ])('rejects $title', ({ testUrl, devUrl, message }) => {
    // Act
    const act = (): string => resolveTestDatabaseName(testUrl, devUrl);

    // Assert
    const error = thrownBy(act);
    expect(error).toBeInstanceOf(UnsafeTestDatabaseError);
    expect(error).toHaveProperty('message', message);
  });
});

describe('test database guard: live current_database()', () => {
  it('accepts a connection to the expected database', () => {
    // Act
    const act = (): void => assertConnectedTo('orders_test', 'orders_test');

    // Assert
    expect(act).not.toThrow();
  });

  it('rejects a connection that landed on another database', () => {
    // Act
    const act = (): void => assertConnectedTo('orders_test', 'orders');

    // Assert
    const error = thrownBy(act);
    expect(error).toBeInstanceOf(UnsafeTestDatabaseError);
    expect(error).toHaveProperty('message', 'Test connection is on database "orders", expected "orders_test"');
  });
});
