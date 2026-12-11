import { OrderStatus } from '@orders/contracts';
import { StrictPageQuery } from '@orders/http-kit';

export const StatusPageQuery = StrictPageQuery.extend({ status: OrderStatus });
