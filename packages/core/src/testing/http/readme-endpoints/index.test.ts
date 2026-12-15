import { describe, expect, it } from 'vitest';
import { DOCS_UI_PATH, OPENAPI_JSON_PATH } from '../../../platform/http/openapi/docs-routes/index.ts';
import { compareReadmeWithRoutes, readmeEndpoints } from './index.ts';

const README = [
  '# @orders/example',
  '',
  '| Method | Path | Auth | Purpose |',
  '|---|---|---|---|',
  '| `DELETE` | `/outside` | none | a table outside the Endpoints section is ignored |',
  '',
  '## Endpoints',
  '',
  'Prose naming `GET` `/in-prose` is not a row.',
  '',
  '| Method | Path | Auth | Purpose |',
  '|---|---|---|---|',
  '| `GET` | `/orders?status=` | key | the query string is not part of the path |',
  '| `PATCH` | `/products/:id/price` | key | a parameter |',
  `| \`GET\` | \`${DOCS_UI_PATH}\` | none | the UI page |`,
  '',
  '## Run locally',
  '',
  '| `PUT` | `/after` | none | a table after the section is ignored |',
].join('\n');

const SERVED = [
  'GET /orders',
  'HEAD /orders',
  'PATCH /products/{id}/price',
  `GET ${DOCS_UI_PATH}`,
  `HEAD ${DOCS_UI_PATH}`,
  `GET ${DOCS_UI_PATH}/static/*`,
  `HEAD ${DOCS_UI_PATH}/`,
];

describe('readmeEndpoints', () => {
  it('reads the Endpoints rows only, as METHOD /path with {id} parameters and no query string', () => {
    expect(readmeEndpoints(README)).toEqual([`GET ${DOCS_UI_PATH}`, 'GET /orders', 'PATCH /products/{id}/price']);
  });

  it('reads nothing from a README without an Endpoints section', () => {
    expect(readmeEndpoints('# no endpoints\n| `GET` | `/x` | none | y |')).toEqual([]);
  });
});

describe('compareReadmeWithRoutes', () => {
  it('reports nothing when every served route but HEAD and the UI files has a row and every row is served', () => {
    expect(compareReadmeWithRoutes(README, SERVED)).toEqual({ undocumented: [], stale: [] });
  });

  it('reports a served route without a row as undocumented', () => {
    expect(compareReadmeWithRoutes(README, [...SERVED, `GET ${OPENAPI_JSON_PATH}`, 'POST /orders'])).toEqual({
      undocumented: [`GET ${OPENAPI_JSON_PATH}`, 'POST /orders'],
      stale: [],
    });
  });

  it('reports a row the app does not serve as stale, a different method or parameter included', () => {
    const served = SERVED.filter((key) => key !== 'PATCH /products/{id}/price');
    expect(compareReadmeWithRoutes(README, [...served, 'PUT /products/{id}/price'])).toEqual({
      undocumented: ['PUT /products/{id}/price'],
      stale: ['PATCH /products/{id}/price'],
    });
  });

  it('requires a row for a route served on HEAD alone: only a HEAD beside its GET goes without one', () => {
    expect(compareReadmeWithRoutes(README, [...SERVED, 'HEAD /head-only'])).toEqual({
      undocumented: ['HEAD /head-only'],
      stale: [],
    });
  });

  it('reports a row listed twice as stale', () => {
    const twice = README.replace('| `PATCH` |', '| `GET` | `/orders` | key | listed again |\n| `PATCH` |');
    expect(compareReadmeWithRoutes(twice, SERVED)).toEqual({ undocumented: [], stale: ['GET /orders'] });
  });
});
