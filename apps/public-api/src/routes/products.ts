import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { getProduct, listProducts } from '@orders/business-logic';
import { cachedProduct, cachedProductList } from '@orders/cache';
import type { CacheDeps } from '@orders/cache';
import type { ProductDto } from '@orders/contracts';
import { parseRequest, StrictIdParam, toProductDto } from '@orders/http-kit';
import type { AppDeps } from '../types.ts';

function cacheDeps(deps: AppDeps, request: FastifyRequest): CacheDeps {
  return { redis: deps.redis, log: request.log };
}

async function list(deps: AppDeps, request: FastifyRequest): Promise<ProductDto[]> {
  return cachedProductList(cacheDeps(deps, request), async () => {
    const products = await listProducts(deps);
    return products.map(toProductDto);
  });
}

async function getById(deps: AppDeps, request: FastifyRequest): Promise<ProductDto> {
  const { id } = parseRequest(StrictIdParam, request.params);
  return cachedProduct(cacheDeps(deps, request), id, async () =>
    toProductDto(await getProduct(deps, { productId: id })),
  );
}

export function productRoutes(deps: AppDeps): FastifyPluginAsync {
  return async (app) => {
    app.get('/products', async (request) => list(deps, request));
    app.get('/products/:id', async (request) => getById(deps, request));
  };
}
