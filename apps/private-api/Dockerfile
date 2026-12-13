# syntax=docker/dockerfile:1
# Build context is the repository root:
#   docker build -f apps/private-api/Dockerfile -t orders-lab/private-api .

# Pinned by digest. The Node version must start with the version in .nvmrc (ci.yml checks it).
ARG NODE_IMAGE=node:26.15.0-alpine3.25@sha256:86e5f875d14818ce8131f24a3e8936c20694140045b8f03b645e60534852424e

# --- pnpm at the exact package.json "packageManager" version, plus every workspace manifest -----------------------
FROM ${NODE_IMAGE} AS manifests
WORKDIR /app
COPY package.json ./
RUN npm install --global "$(node -p "require('./package.json').packageManager.split('+')[0]")"
COPY pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/contracts/package.json packages/contracts/
COPY packages/core/package.json packages/core/
COPY apps/private-api/package.json apps/private-api/

# --- production dependencies of the app and its workspace packages (no Prisma CLI) --------------------------------
FROM manifests AS prod-deps
RUN --mount=type=cache,id=orders-pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --prod --filter @orders/private-api... --store-dir=/pnpm/store

# --- Prisma client: the CLI is a devDependency of @orders/core, so it lives only in this stage ---------------------
FROM manifests AS prisma-client
RUN --mount=type=cache,id=orders-pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --filter @orders/core --store-dir=/pnpm/store
COPY packages/core/prisma.config.ts packages/core/
COPY packages/core/prisma/schema.prisma packages/core/prisma/
# prisma.config.ts reads DATABASE_URL; generate never connects, so a placeholder is enough.
RUN cd packages/core && DATABASE_URL=postgresql://build@localhost/build ./node_modules/.bin/prisma generate

# --- runtime --------------------------------------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS runtime
# Nothing installs packages at runtime: drop npm and npx.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx
ENV NODE_ENV=production
WORKDIR /app
COPY --from=prod-deps /app /app
COPY --from=prisma-client /app/packages/core/generated packages/core/generated
# Sources last: a code change rebuilds only these layers.
COPY packages/contracts/src packages/contracts/src
COPY packages/core/src packages/core/src
# @orders/core's entry re-exports seed() (src/index.ts -> ../prisma/seed.ts): only these modules, no schema or migrations.
COPY packages/core/prisma/seed.ts packages/core/prisma/seed-data.ts packages/core/prisma/types.ts packages/core/prisma/
COPY apps/private-api/src apps/private-api/src
WORKDIR /app/apps/private-api
USER node
EXPOSE 3001
# Liveness only (/health is static); /ready also checks PostgreSQL and Redis.
HEALTHCHECK --interval=10s --timeout=3s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.PORT ?? 3001}/health`).then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
# Exec form: node is PID 1 and receives SIGTERM itself, so the graceful shutdown runs.
CMD ["node", "src/server.ts"]
