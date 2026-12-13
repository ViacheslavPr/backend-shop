# syntax=docker/dockerfile:1
# Migration image: applies packages/core/prisma/migrations with `prisma migrate deploy` (never resets, never seeds).
# Build context is the repository root:
#   docker build -f packages/core/Dockerfile -t orders/migrate .
# Run with DATABASE_URL set to the target database.

ARG NODE_IMAGE=node:26.15.0-alpine3.25

# --- build: production dependencies of @orders/core (the Prisma CLI among them) ------------------------------------
FROM ${NODE_IMAGE} AS build
# Node 26 no longer bundles corepack; corepack then installs the exact pnpm from package.json "packageManager".
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN npm install --global corepack@0.37.0 && corepack enable pnpm
WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/contracts/package.json packages/contracts/
COPY packages/core/package.json packages/core/
RUN --mount=type=cache,id=orders-pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --prod --filter @orders/core --store-dir=/pnpm/store

COPY packages/core/prisma.config.ts packages/core/
COPY packages/core/prisma/schema.prisma packages/core/prisma/
COPY packages/core/prisma/migrations packages/core/prisma/migrations

# --- runtime --------------------------------------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /app /app
WORKDIR /app/packages/core
USER node
# Exec form; the .bin/prisma shim runs the CLI with node.
CMD ["./node_modules/.bin/prisma", "migrate", "deploy"]
