# syntax=docker/dockerfile:1
# Build context is the repository root:
#   docker build -f apps/private-api/Dockerfile -t orders/private-api .

ARG NODE_IMAGE=node:26.15.0-alpine3.25

# --- build: production dependencies of the app and its workspace packages, Prisma client --------------------------
FROM ${NODE_IMAGE} AS build
# Node 26 no longer bundles corepack; corepack then installs the exact pnpm from package.json "packageManager".
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN npm install --global corepack@0.37.0 && corepack enable pnpm
WORKDIR /app

# Manifests first: the dependency layer is rebuilt only when a manifest or the lockfile changes.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/contracts/package.json packages/contracts/
COPY packages/core/package.json packages/core/
COPY apps/private-api/package.json apps/private-api/
RUN --mount=type=cache,id=orders-pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --prod --filter @orders/private-api... --store-dir=/pnpm/store

COPY packages/contracts/src packages/contracts/src
COPY packages/core/prisma packages/core/prisma
COPY packages/core/prisma.config.ts packages/core/
COPY packages/core/src packages/core/src
# prisma.config.ts reads DATABASE_URL; generate never connects, so a placeholder is enough.
RUN cd packages/core && DATABASE_URL=postgresql://build@localhost/build ./node_modules/.bin/prisma generate
COPY apps/private-api/src apps/private-api/src

# --- runtime --------------------------------------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /app /app
WORKDIR /app/apps/private-api
USER node
EXPOSE 3001
# Liveness only (/health is static); /ready also checks PostgreSQL and Redis.
HEALTHCHECK --interval=10s --timeout=3s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.PORT ?? 3001}/health`).then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
# Exec form: node is PID 1 and receives SIGTERM itself, so the graceful shutdown runs.
CMD ["node", "src/server.ts"]
