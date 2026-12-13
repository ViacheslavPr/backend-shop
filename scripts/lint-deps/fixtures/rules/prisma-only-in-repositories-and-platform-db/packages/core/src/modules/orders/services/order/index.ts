import { client } from '../../../../../generated/prisma/client.ts';
import { name } from '@prisma/client';
import type { Client } from '../../../../../generated/prisma/client.ts';
export const service: [string, string, Client?] = [client, name];
