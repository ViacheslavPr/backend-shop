import type { StatusHistoryEntry } from '@orders/business-logic';
import type { OrderStatusHistoryEntryDto } from '@orders/contracts';

export function toStatusHistoryEntryDto(entry: StatusHistoryEntry): OrderStatusHistoryEntryDto {
  return {
    fromStatus: entry.fromStatus,
    toStatus: entry.toStatus,
    changedAt: entry.changedAt.toISOString(),
  };
}
