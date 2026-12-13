import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { compareReadmeWithSchema, envNamesOf, readmeDefaults } from './index.ts';

const README = [
  '# @orders/example',
  '',
  '| Variable | Required | Default | Rule |',
  '|---|---|---|---|',
  '| `OUTSIDE` | no | `1` | a table outside the Configuration section is ignored |',
  '',
  '## Configuration',
  '',
  'Prose naming `IN_PROSE` is not a row.',
  '',
  '| Variable | Required | Default | Rule |',
  '|---|---|---|---|',
  '| `PORT` | no | `3000` | digits only |',
  '| `DATABASE_URL` | yes | - | non-empty |',
  '| `LOG_LEVEL` | no | `info` | a level |',
  '',
  '## Run locally',
  '',
  '| `AFTER` | no | `2` | a table after the section is ignored |',
].join('\n');

const Schema = z.object({ PORT: z.string(), DATABASE_URL: z.string(), LOG_LEVEL: z.string() });

describe('envNamesOf', () => {
  it('returns the keys of the schema, sorted', () => {
    expect(envNamesOf(Schema)).toEqual(['DATABASE_URL', 'LOG_LEVEL', 'PORT']);
  });

  it('returns no names for an empty schema', () => {
    expect(envNamesOf(z.object({}))).toEqual([]);
  });
});

describe('compareReadmeWithSchema', () => {
  it('finds nothing when the Configuration table has exactly the schema keys', () => {
    expect(compareReadmeWithSchema(README, Schema)).toEqual({ undocumented: [], stale: [] });
  });

  it('reports a schema key with no row as undocumented', () => {
    const schema = Schema.extend({ REDIS_URL: z.string() });

    expect(compareReadmeWithSchema(README, schema)).toEqual({ undocumented: ['REDIS_URL'], stale: [] });
  });

  it('reports a row with no schema key as stale', () => {
    const schema = Schema.omit({ LOG_LEVEL: true });

    expect(compareReadmeWithSchema(README, schema)).toEqual({ undocumented: [], stale: ['LOG_LEVEL'] });
  });

  it('does not count a name mentioned in prose or in a table outside the section', () => {
    const schema = z.object({ IN_PROSE: z.string(), OUTSIDE: z.string(), AFTER: z.string() });

    expect(compareReadmeWithSchema(README, schema)).toEqual({
      undocumented: ['AFTER', 'IN_PROSE', 'OUTSIDE'],
      stale: ['DATABASE_URL', 'LOG_LEVEL', 'PORT'],
    });
  });

  it('reports every key as undocumented when the README has no Configuration section', () => {
    expect(compareReadmeWithSchema('# @orders/example\n', Schema)).toEqual({
      undocumented: ['DATABASE_URL', 'LOG_LEVEL', 'PORT'],
      stale: [],
    });
  });
});

describe('readmeDefaults', () => {
  it('maps each Configuration row to its default cell without backticks; "-" means no default', () => {
    expect(readmeDefaults(README)).toEqual({ PORT: '3000', DATABASE_URL: '-', LOG_LEVEL: 'info' });
  });
});
