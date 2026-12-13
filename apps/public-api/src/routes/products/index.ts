import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { getProduct, listProducts } from '@orders/core';
import { cachedProduct, cachedProductList } from '@orders/core';
import type { CacheDeps } from '@orders/core';
import type { ProductDto } from '@orders/contracts';
import { parseRequest, StrictIdParam, toProductDto } from '@orders/core/http';
import type { PublicAppDeps } from '../../types.ts';

function cacheDeps(deps: PublicAppDeps, request: FastifyRequest): CacheDeps {
  return { redis: deps.redis, log: request.log };
}

async function list(deps: PublicAppDeps, request: FastifyRequest): Promise<ProductDto[]> {
  return cachedProductList(cacheDeps(deps, request), async () => {
    const products = await listProducts(deps);
    return products.map(toProductDto);
  });
}

async function getById(deps: PublicAppDeps, request: FastifyRequest): Promise<ProductDto> {
  const { id } = parseRequest(StrictIdParam, request.params);
  return cachedProduct(cacheDeps(deps, request), id, async () =>
    toProductDto(await getProduct(deps, { productId: id })),
  );
}

export function productRoutes(deps: PublicAppDeps): FastifyPluginAsync {
  return async (app) => {
    app.get('/products', async (request) => list(deps, request));
    app.get('/products/:id', async (request) => getById(deps, request));
  };
}
