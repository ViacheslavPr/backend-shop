import { describe, expect, it } from 'vitest';
import { LOOPBACK } from '../../http/free-port/index.ts';
import { testDatabaseUrl } from '../truncate/index.ts';
import { databaseUrlOnPort, unreachableDatabaseUrl } from './index.ts';

function withoutHost(url: string): Readonly<Record<string, string>> {
  const { protocol, username, password, pathname, search, hash } = new URL(url);
  return { protocol, username, password, pathname, search, hash };
}

describe('databaseUrlOnPort', () => {
  it('keeps credentials, database and options of the test URL and changes only host and port', () => {
    const url = new URL(databaseUrlOnPort(1));

    expect(url.hostname).toBe(LOOPBACK);
    expect(url.port).toBe('1');
    expect(withoutHost(url.toString())).toEqual(withoutHost(testDatabaseUrl));
  });
});

describe('unreachableDatabaseUrl', () => {
  it('points at a port other than the test database one', async () => {
    const url = new URL(await unreachableDatabaseUrl());

    expect(url.port).not.toBe(new URL(testDatabaseUrl).port);
    expect(withoutHost(url.toString())).toEqual(withoutHost(testDatabaseUrl));
  });
});
