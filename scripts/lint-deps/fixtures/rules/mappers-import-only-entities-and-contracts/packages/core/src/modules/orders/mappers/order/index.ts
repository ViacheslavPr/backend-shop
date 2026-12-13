import type { Service } from '../../services/order/index.ts';
import { money } from '../../../../shared/money/index.ts';
import { z } from 'zod';
import { order } from '../../entities/order/index.ts';
import type { OrderDto } from '../../../../../../contracts/src/index.ts';
export const toDto = (service: Service): OrderDto => ({ order, money, service, z });
