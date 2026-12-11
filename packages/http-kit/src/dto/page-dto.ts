import type { Page } from '@orders/business-logic';
import type { PageDto } from '../types.ts';

export function toPageDto<T, U>(page: Page<T>, mapItem: (item: T) => U): PageDto<U> {
  return { items: page.items.map(mapItem), nextCursor: page.nextCursor };
}
