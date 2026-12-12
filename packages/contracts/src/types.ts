import type { EVENT_TYPES } from './events/event.contracts.ts';

export type EventType = (typeof EVENT_TYPES)[number];
