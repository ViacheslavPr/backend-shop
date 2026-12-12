import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import { createProduct, updateProductPrice } from '@orders/core';
import { invalidateProduct, invalidateProductList } from '@orders/core';
import type { CacheDeps } from '@orders/core';
import { CreateProductRequest, UpdateProductPriceRequest } from '@orders/contracts';
import type { ProductDto } from '@orders/contracts';
import { CREATED, parseRequest, StrictIdParam, toProductDto } from '@orders/core/http';
import type { AppDeps } from '../../types.ts';

function cacheDeps(deps: AppDeps, request: FastifyRequest): CacheDeps {
  return { redis: deps.redis, log: request.log };
}

// Invalidation runs only after the business call has returned, i.e. after the DB commit.
// If it fails (Redis down), the worker drops the same keys when it handles the outbox event written in that commit
// (product.created / product.price_changed); until then the stale entry lives at most CATALOG_TTL_SECONDS.
async function create(deps: AppDeps, request: FastifyRequest, reply: FastifyReply): Promise<ProductDto> {
  const input = parseRequest(CreateProductRequest, request.body);
  const product = await createProduct(deps, input);
  await invalidateProductList(cacheDeps(deps, request));
  reply.code(CREATED);
  return toProductDto(product);
}

// An unchanged price still invalidates: cheaper than a branch, and harmless.
async function changePrice(deps: AppDeps, request: FastifyRequest): Promise<ProductDto> {
  const { id } = parseRequest(StrictIdParam, request.params);
  const { priceMinor } = parseRequest(UpdateProductPriceRequest, request.body);
  const product = await updateProductPrice(deps, { productId: id, priceMinor });
  await invalidateProduct(cacheDeps(deps, request), id);
  return toProductDto(product);
}

export function productRoutes(deps: AppDeps): FastifyPluginAsync {
  return async (app) => {
    app.post('/products', async (request, reply) => create(deps, request, reply));
    app.patch('/products/:id/price', async (request) => changePrice(deps, request));
  };
}
