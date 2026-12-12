import type { Page } from '../../modules/types.ts';
import type { PageDto } from '../../platform/http/types.ts';

export function toPageDto<T, U>(page: Page<T>, mapItem: (item: T) => U): PageDto<U> {
  return { items: page.items.map(mapItem), nextCursor: page.nextCursor };
}
