import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import { createOrder, getOrder, getOrderStatusHistory, listUserOrders, NotFoundError } from '@orders/core';
import type { CreateOrderInput, CreateOrderResult } from '@orders/core';
import { CreateOrderRequest } from '@orders/contracts';
import type { OrderDto, OrderStatusHistoryEntryDto } from '@orders/contracts';
import {
  CREATED,
  OK,
  parseRequest,
  StrictIdParam,
  StrictPageQuery,
  toOrderDto,
  toPageDto,
  toStatusHistoryEntryDto,
  UnauthorizedError,
} from '@orders/core/http';
import type { PageDto } from '@orders/core/http';
import type { AppDeps } from '../../types.ts';
import { BEARER_CHALLENGE } from '../../auth/authenticate/index.ts';
import { authenticatedUser } from '../../auth/request-user/index.ts';
import { IdempotencyKeyHeader } from '../request-schemas/index.ts';

function isDeletedUser(error: unknown): boolean {
  return error instanceof NotFoundError && error.entity === 'user';
}

// The auth hook already refused deleted users; this covers a user deleted between the hook and the insert.
async function createOrderForExistingUser(deps: AppDeps, input: CreateOrderInput): Promise<CreateOrderResult> {
  try {
    return await createOrder(deps, input);
  } catch (error: unknown) {
    throw isDeletedUser(error) ? new UnauthorizedError(BEARER_CHALLENGE) : error;
  }
}

async function create(deps: AppDeps, request: FastifyRequest, reply: FastifyReply): Promise<OrderDto> {
  const userId = authenticatedUser(request);
  const { 'idempotency-key': idempotencyKey } = parseRequest(IdempotencyKeyHeader, request.headers);
  const { items } = parseRequest(CreateOrderRequest, request.body);
  const { order, replayed } = await createOrderForExistingUser(deps, { userId, idempotencyKey, items });
  reply.code(replayed ? OK : CREATED);
  return toOrderDto(order);
}

async function list(deps: AppDeps, request: FastifyRequest): Promise<PageDto<OrderDto>> {
  const userId = authenticatedUser(request);
  const { limit, cursor } = parseRequest(StrictPageQuery, request.query);
  return toPageDto(await listUserOrders(deps, { userId, limit, cursor }), toOrderDto);
}

async function getById(deps: AppDeps, request: FastifyRequest): Promise<OrderDto> {
  const userId = authenticatedUser(request);
  const { id } = parseRequest(StrictIdParam, request.params);
  return toOrderDto(await getOrder(deps, { userId, orderId: id }));
}

async function getHistory(deps: AppDeps, request: FastifyRequest): Promise<OrderStatusHistoryEntryDto[]> {
  const userId = authenticatedUser(request);
  const { id } = parseRequest(StrictIdParam, request.params);
  const history = await getOrderStatusHistory(deps, { userId, orderId: id });
  return history.map(toStatusHistoryEntryDto);
}

export function orderRoutes(deps: AppDeps): FastifyPluginAsync {
  return async (app) => {
    app.post('/orders', async (request, reply) => create(deps, request, reply));
    app.get('/orders', async (request) => list(deps, request));
    app.get('/orders/:id', async (request) => getById(deps, request));
    app.get('/orders/:id/history', async (request) => getHistory(deps, request));
  };
}
