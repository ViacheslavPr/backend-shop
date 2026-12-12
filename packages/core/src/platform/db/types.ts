import type { Prisma, PrismaClient } from '../../../generated/prisma/client.ts';

/** Effects injected into every scenario; business-logic never creates its own connection. */
export interface Deps {
  readonly prisma: PrismaClient;
}

export type Tx = Prisma.TransactionClient;
