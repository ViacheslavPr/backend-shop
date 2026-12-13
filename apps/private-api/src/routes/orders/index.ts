import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { changeOrderStatus, getOrderById, getOrderStatusHistoryById, listOrdersByStatus } from '@orders/core';
import { ChangeOrderStatusRequest } from '@orders/contracts';
import type { OrderDto, OrderStatusHistoryEntryDto } from '@orders/contracts';
import { parseRequest, StrictIdParam, toOrderDto, toPageDto, toStatusHistoryEntryDto } from '@orders/core/http';
import type { PageDto } from '@orders/core/http';
import type { PrivateAppDeps } from '../../types.ts';
import { StatusPageQuery } from '../request-schemas/index.ts';

async function list(deps: PrivateAppDeps, request: FastifyRequest): Promise<PageDto<OrderDto>> {
  const { status, limit, cursor } = parseRequest(StatusPageQuery, request.query);
  return toPageDto(await listOrdersByStatus(deps, { status, limit, cursor }), toOrderDto);
}

async function getById(deps: PrivateAppDeps, request: FastifyRequest): Promise<OrderDto> {
  const { id } = parseRequest(StrictIdParam, request.params);
  return toOrderDto(await getOrderById(deps, { orderId: id }));
}

async function getHistory(deps: PrivateAppDeps, request: FastifyRequest): Promise<OrderStatusHistoryEntryDto[]> {
  const { id } = parseRequest(StrictIdParam, request.params);
  const history = await getOrderStatusHistoryById(deps, { orderId: id });
  return history.map(toStatusHistoryEntryDto);
}

async function changeStatus(deps: PrivateAppDeps, request: FastifyRequest): Promise<OrderDto> {
  const { id } = parseRequest(StrictIdParam, request.params);
  const { toStatus } = parseRequest(ChangeOrderStatusRequest, request.body);
  return toOrderDto(await changeOrderStatus(deps, { orderId: id, toStatus }));
}

export function orderRoutes(deps: PrivateAppDeps): FastifyPluginAsync {
  return async (app) => {
    app.get('/orders', async (request) => list(deps, request));
    app.get('/orders/:id', async (request) => getById(deps, request));
    app.get('/orders/:id/history', async (request) => getHistory(deps, request));
    app.post('/orders/:id/status', async (request) => changeStatus(deps, request));
  };
}
