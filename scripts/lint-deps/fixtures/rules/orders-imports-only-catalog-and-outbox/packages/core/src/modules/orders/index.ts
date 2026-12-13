import { auth } from '../auth/index.ts';
import { billing } from '../billing/index.ts';
import { catalog } from '../catalog/index.ts';
import { outbox } from '../outbox/index.ts';
export const orders = [auth, billing, catalog, outbox];
