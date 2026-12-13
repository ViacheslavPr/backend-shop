import { describe, expect, it } from 'vitest';
import { DEFAULT_PAGE_LIMIT, OrderStatus } from '@orders/contracts';
import { buildOpenApiDocument } from '@orders/core/http';
import { PAGE_CURSOR_JSON, PAGE_LIMIT_JSON } from '@orders/core/testing';
import { StatusPageQuery } from './index.ts';

describe('StatusPageQuery', () => {
  it.each(OrderStatus.options)('accepts status %s with the default page size', (status) => {
    expect(StatusPageQuery.parse({ status })).toEqual({ status, limit: DEFAULT_PAGE_LIMIT });
  });

  it.each([['missing', {}], ['lower case', { status: 'created' }], ['unknown', { status: 'PAID' }]])('rejects a status that is %s on the status path', (_case, query) => {
    expect(StatusPageQuery.safeParse(query).error?.issues.map((issue) => issue.path)).toEqual([['status']]);
  });
});

describe('StatusPageQuery in an OpenAPI document', () => {
  it('is the page parameters of StrictPageQuery plus a required status that points at the OrderStatus component', () => {
    const document = buildOpenApiDocument({ title: 'Query', version: '0.0.0' }, [
      { method: 'GET', path: '/orders', operationId: 'listOrdersByStatus', tags: [], summary: 'List', query: StatusPageQuery, responses: { 200: { description: 'OK' } } },
    ]);

    expect(document.paths['/orders']?.get?.parameters).toStrictEqual([
      { name: 'limit', in: 'query', required: false, schema: PAGE_LIMIT_JSON },
      { name: 'cursor', in: 'query', required: false, schema: PAGE_CURSOR_JSON },
      { name: 'status', in: 'query', required: true, schema: { $ref: '#/components/schemas/OrderStatus' } },
    ]);
    expect(document.components.schemas).toStrictEqual({
      OrderStatus: { type: 'string', enum: OrderStatus.options, description: OrderStatus.meta()?.description, examples: OrderStatus.meta()?.examples },
    });
  });
});
