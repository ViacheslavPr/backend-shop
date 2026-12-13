# syntax=docker/dockerfile:1
# Build context is the repository root:
#   docker build -f apps/worker/Dockerfile -t orders-lab/worker .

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
COPY apps/worker/package.json apps/worker/

# --- production dependencies of the worker and its workspace packages (no Prisma CLI) --------------------------------
FROM manifests AS prod-deps
RUN --mount=type=cache,id=orders-pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --prod --filter @orders/worker... --store-dir=/pnpm/store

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
COPY apps/worker/src apps/worker/src
WORKDIR /app/apps/worker
USER node
# No HTTP listener, so no HEALTHCHECK. Exec form: node is PID 1 and receives SIGTERM itself; the batch in flight
# finishes within SHUTDOWN_TIMEOUT_MS (35 s in .env.example), so the container needs a longer stop grace period.
CMD ["node", "src/main.ts"]
