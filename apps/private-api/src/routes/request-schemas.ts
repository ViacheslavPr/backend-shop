import { OrderStatus } from '@orders/contracts';
import { StrictPageQuery } from '@orders/core/http';

export const StatusPageQuery = StrictPageQuery.extend({ status: OrderStatus });
