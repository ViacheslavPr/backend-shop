import type { PrismaClient } from '../../../../generated/prisma/client.ts';
import { createPrismaClient } from '../../../platform/db/create-prisma-client/index.ts';
import type { CreatePrismaClientOptions } from '../../../platform/db/types.ts';

/** Runs `use` with a client of its own on `url` and always disconnects it, also when `use` throws. */
export async function withClient<T>(
  url: string,
  use: (prisma: PrismaClient) => Promise<T>,
  options?: CreatePrismaClientOptions,
): Promise<T> {
  const prisma = createPrismaClient(url, options);
  try {
    return await use(prisma);
  } finally {
    await prisma.$disconnect();
  }
}
