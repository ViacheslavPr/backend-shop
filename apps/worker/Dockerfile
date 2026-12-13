# syntax=docker/dockerfile:1
# Build context is the repository root:
#   docker build -f apps/worker/Dockerfile -t orders/worker .

ARG NODE_IMAGE=node:26.15.0-alpine3.25

# --- build: production dependencies of the worker and its workspace packages, Prisma client -----------------------
FROM ${NODE_IMAGE} AS build
# Node 26 no longer bundles corepack; corepack then installs the exact pnpm from package.json "packageManager".
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN npm install --global corepack@0.37.0 && corepack enable pnpm
WORKDIR /app

# Manifests first: the dependency layer is rebuilt only when a manifest or the lockfile changes.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/contracts/package.json packages/contracts/
COPY packages/core/package.json packages/core/
COPY apps/worker/package.json apps/worker/
RUN --mount=type=cache,id=orders-pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --prod --filter @orders/worker... --store-dir=/pnpm/store

COPY packages/contracts/src packages/contracts/src
COPY packages/core/prisma packages/core/prisma
COPY packages/core/prisma.config.ts packages/core/
COPY packages/core/src packages/core/src
# prisma.config.ts reads DATABASE_URL; generate never connects, so a placeholder is enough.
RUN cd packages/core && DATABASE_URL=postgresql://build@localhost/build ./node_modules/.bin/prisma generate
COPY apps/worker/src apps/worker/src

# --- runtime --------------------------------------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /app /app
WORKDIR /app/apps/worker
USER node
# No HTTP listener, so no HEALTHCHECK. Exec form: node is PID 1 and receives SIGTERM itself; the batch in flight
# finishes within SHUTDOWN_TIMEOUT_MS (default 35 s), so give the container a longer stop grace period.
CMD ["node", "src/main.ts"]
