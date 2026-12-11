import type { EVENT_TYPES } from './orders/events.ts';

export type EventType = (typeof EVENT_TYPES)[number];
