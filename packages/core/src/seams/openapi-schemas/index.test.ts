import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import {
  ChangeOrderStatusRequest,
  CreateOrderRequest,
  CreateProductRequest,
  LoginRequest,
  LogoutRequest,
  OrderDto,
  OrderPageDto,
  OrderStatusHistoryEntryDto,
  ProductDto,
  ReadinessResponse,
  RefreshRequest,
  RegisterRequest,
  TokenResponse,
  UpdateProductPriceRequest,
} from '@orders/contracts';
import { StrictIdParam, StrictPageQuery, buildOpenApiDocument, problemResponses } from '../../http.ts';
import type { OpenApiDocument, OperationSpec } from '../../http.ts';
import { openApiExampleFailures, openApiProblems, openApiSchemaGaps } from '../../testing/openapi/index.ts';

// Every request body and response body the routes of both APIs parse or send, plus the core parameter schemas.
const REQUEST_BODIES: readonly z.ZodType[] = [
  RegisterRequest,
  LoginRequest,
  RefreshRequest,
  LogoutRequest,
  CreateOrderRequest,
  ChangeOrderStatusRequest,
  CreateProductRequest,
  UpdateProductPriceRequest,
];
const RESPONSE_BODIES: readonly z.ZodType[] = [
  TokenResponse,
  ProductDto,
  OrderDto,
  OrderPageDto,
  OrderStatusHistoryEntryDto,
  ReadinessResponse,
];

// The meta id names the operation, so the list cannot drift from the ids.
function nameOf(schema: z.ZodType): string {
  return schema.meta()?.id ?? '';
}

function bodyOperation(body: z.ZodType): OperationSpec {
  const name = nameOf(body);
  return {
    method: 'PUT',
    path: `/in/${name}`,
    operationId: `put${name}`,
    tags: ['schemas'],
    summary: name,
    body,
    responses: { 204: { description: 'Accepted' } },
  };
}

function responseOperation(schema: z.ZodType): OperationSpec {
  const name = nameOf(schema);
  return {
    method: 'GET',
    path: `/out/${name}/{id}`,
    operationId: `get${name}`,
    tags: ['schemas'],
    summary: name,
    params: StrictIdParam,
    query: StrictPageQuery,
    responses: {
      200: { description: name, schema },
      ...problemResponses({ 400: ['VALIDATION_FAILED'], 500: ['INTERNAL'] }),
    },
  };
}

function routeSchemasDocument(): OpenApiDocument {
  return buildOpenApiDocument({ title: 'Route schemas', version: '0.0.0' }, [
    ...REQUEST_BODIES.map(bodyOperation),
    ...RESPONSE_BODIES.map(responseOperation),
  ]);
}

describe('the schemas the routes use, as one OpenAPI document', () => {
  it('turn into exactly these components, nested ones (OrderItemDto, OrderStatus) included', () => {
    expect(Object.keys(routeSchemasDocument().components.schemas).toSorted()).toEqual(
      [
        'RegisterRequest',
        'LoginRequest',
        'RefreshRequest',
        'LogoutRequest',
        'CreateOrderRequest',
        'ChangeOrderStatusRequest',
        'CreateProductRequest',
        'UpdateProductPriceRequest',
        'TokenResponse',
        'ProductDto',
        'OrderDto',
        'OrderPageDto',
        'OrderStatusHistoryEntryDto',
        'ReadinessResponse',
        'OrderItemDto',
        'OrderStatus',
        'ProblemDetails',
      ].toSorted(),
    );
  });

  it('leave no gap: every component has a description, every body is a component, every parameter is described', () => {
    expect(openApiSchemaGaps(routeSchemasDocument())).toEqual([]);
  });

  it('carry examples that pass the JSON schema the document gives them', async () => {
    expect(await openApiExampleFailures(routeSchemasDocument())).toEqual([]);
  });

  it('form a valid OpenAPI 3.1 document', async () => {
    expect(await openApiProblems(routeSchemasDocument())).toEqual([]);
  });
});
