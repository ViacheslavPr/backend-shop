import type { Prisma, PrismaClient } from '../../../generated/prisma/client.ts';

/** Effects injected into every scenario; business-logic never creates its own connection. */
export interface Deps {
  readonly prisma: PrismaClient;
}

export type Tx = Prisma.TransactionClient;

/** A parameterised SQL fragment (Prisma.sql); lets module types name one without importing Prisma. */
export type SqlFragment = Prisma.Sql;
