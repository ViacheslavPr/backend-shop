import type { DOMAIN_ERROR_CODE } from './domain-error-code/index.ts';

export type DomainErrorCode = (typeof DOMAIN_ERROR_CODE)[keyof typeof DOMAIN_ERROR_CODE];

export type NotFoundEntity = 'user' | 'product' | 'order';
