import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../../../../generated/prisma/client.ts';

export function createPrismaClient(connectionString: string | undefined = process.env['DATABASE_URL']): PrismaClient {
  if (connectionString === undefined || connectionString === '') {
    throw new Error('DATABASE_URL is not set');
  }
  return new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
}
