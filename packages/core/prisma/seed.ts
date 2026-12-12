import { config as loadEnvFile } from 'dotenv';
import type { Prisma, PrismaClient } from '../generated/prisma/client.ts';
import { hashPassword } from '../src/modules/auth/services/password.ts';
import { computeOrderRequestHash } from '../src/modules/orders/entities/order-request-hash.entity.ts';
import { createPrismaClient } from '../src/platform/db/create-prisma-client.ts';
import {
  CONFIRMED_ORDER,
  CREATED_ORDER,
  MOUSE_PRICE_AFTER_ORDERS_MINOR,
  PRODUCTS,
  SHIPPED_ORDER,
  USERS,
} from './seed-data.ts';
import type {
  OrderSeed,
  ProductSeed,
  SeededRefs,
  SeedResult,
  StatusStep,
  StoredProduct,
  Transaction,
  UserSeed,
} from './types.ts';

export type { SeedResult } from './types.ts';

export async function seed(prisma: PrismaClient): Promise<SeedResult> {
  return prisma.$transaction(async (tx) => {
    await clearAllTables(tx);
    const refs = await createUsersAndProducts(tx);
    const orders: [number, number, number] = [
      await createOrder(tx, refs, SHIPPED_ORDER),
      await createOrder(tx, refs, CREATED_ORDER),
      await createOrder(tx, refs, CONFIRMED_ORDER),
    ];
    await tx.product.update({
      where: { id: refs.products.mouse.id },
      data: { priceMinor: MOUSE_PRICE_AFTER_ORDERS_MINOR },
    });
    return { users: refs.users, products: productIds(refs.products), orders };
  });
}

async function clearAllTables(tx: Transaction): Promise<void> {
  await tx.$executeRaw`TRUNCATE users, products, orders, order_items, order_status_history, outbox_events, refresh_tokens RESTART IDENTITY CASCADE`;
}

async function createUsersAndProducts(tx: Transaction): Promise<SeededRefs> {
  const users = {
    anna: await createUser(tx, USERS.anna),
    boris: await createUser(tx, USERS.boris),
  };
  const products = {
    keyboard: await createProduct(tx, PRODUCTS.keyboard),
    mouse: await createProduct(tx, PRODUCTS.mouse),
    monitor: await createProduct(tx, PRODUCTS.monitor),
  };
  return { users, products };
}

/** Hashed exactly as registerUser hashes (argon2id, library defaults, NFC-normalized). */
async function createUser(tx: Transaction, { email, name, password }: UserSeed): Promise<number> {
  const passwordHash = await hashPassword(password);
  const created = await tx.user.create({ data: { email, name, passwordHash }, select: { id: true } });
  return created.id;
}

async function createProduct(tx: Transaction, product: ProductSeed): Promise<StoredProduct> {
  return tx.product.create({ data: product, select: { id: true, priceMinor: true } });
}

/** Item prices are snapshotted from the stored product row, not from the seed literals. */
async function createOrder(tx: Transaction, refs: SeededRefs, order: OrderSeed): Promise<number> {
  const [firstStep, ...laterSteps] = order.statuses;
  const items = order.items.map(({ product, quantity }) => ({
    productId: refs.products[product].id,
    quantity,
    unitPriceMinor: refs.products[product].priceMinor,
  }));
  const created = await tx.order.create({
    data: {
      userId: refs.users[order.user],
      idempotencyKey: order.idempotencyKey,
      requestHash: computeOrderRequestHash(items),
      status: (laterSteps.at(-1) ?? firstStep).status,
      createdAt: firstStep.at,
      items: { create: items },
      statusHistory: { create: toHistoryRows(order.statuses) },
    },
    select: { id: true },
  });
  return created.id;
}

function toHistoryRows(
  steps: readonly StatusStep[],
): Prisma.OrderStatusHistoryCreateWithoutOrderInput[] {
  return steps.map((step, index) => ({
    fromStatus: steps[index - 1]?.status ?? null,
    toStatus: step.status,
    changedAt: step.at,
  }));
}

function productIds(products: SeededRefs['products']): SeedResult['products'] {
  return { keyboard: products.keyboard.id, mouse: products.mouse.id, monitor: products.monitor.id };
}

async function runSeedFromCommandLine(): Promise<void> {
  // Fallback only: an already-set DATABASE_URL (e.g. the test DB) must win over .env.
  loadEnvFile({ quiet: true, override: false });
  const prisma = createPrismaClient();
  try {
    console.log(await seed(prisma));
  } finally {
    await prisma.$disconnect();
  }
}

if (import.meta.main) {
  await runSeedFromCommandLine();
}
