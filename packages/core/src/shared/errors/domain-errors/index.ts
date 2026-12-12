import type { OrderStatus } from '@orders/contracts';
import type { DomainErrorCode, NotFoundEntity } from '../types.ts';
import { DOMAIN_ERROR_CODE } from '../domain-error-code/index.ts';

/** Base of every business-rule failure; `code` is the stable string apps map to HTTP. */
export abstract class DomainError extends Error {
  abstract readonly code: DomainErrorCode;
  /** Structured, client-safe context of the failure. */
  abstract readonly details: Readonly<Record<string, unknown>>;

  constructor(message: string) {
    super(message);
    this.name = new.target.name;
  }
}

export class NotFoundError extends DomainError {
  readonly code = DOMAIN_ERROR_CODE.notFound;
  readonly entity: NotFoundEntity;
  get details(): { readonly entity: NotFoundEntity } {
    return { entity: this.entity };
  }

  constructor(entity: NotFoundEntity) {
    super(`${entity} not found`);
    this.entity = entity;
  }
}

export class UnknownProductsError extends DomainError {
  readonly code = DOMAIN_ERROR_CODE.unknownProducts;
  readonly productIds: readonly number[];
  get details(): { readonly productIds: readonly number[] } {
    return { productIds: this.productIds };
  }

  constructor(productIds: readonly number[]) {
    super(`Unknown products: ${productIds.join(', ')}`);
    // A copy: the caller may keep mutating its array after the error is thrown.
    this.productIds = Object.freeze([...productIds]);
  }
}

export class IdempotencyConflictError extends DomainError {
  readonly code = DOMAIN_ERROR_CODE.idempotencyConflict;
  readonly details = {};

  constructor() {
    super('Idempotency key was already used with a different request');
  }
}

export class InvalidStatusTransitionError extends DomainError {
  readonly code = DOMAIN_ERROR_CODE.invalidStatusTransition;
  readonly from: OrderStatus;
  readonly to: OrderStatus;
  get details(): { readonly from: OrderStatus; readonly to: OrderStatus } {
    return { from: this.from, to: this.to };
  }

  constructor(from: OrderStatus, to: OrderStatus) {
    super(`Order status cannot change from ${from} to ${to}`);
    this.from = from;
    this.to = to;
  }
}

export class ConcurrentModificationError extends DomainError {
  readonly code = DOMAIN_ERROR_CODE.concurrentModification;
  readonly details = {};

  constructor() {
    super('The resource was modified concurrently');
  }
}

export class EmailTakenError extends DomainError {
  readonly code = DOMAIN_ERROR_CODE.emailTaken;
  readonly details = {};

  constructor() {
    super('Email is already taken');
  }
}

export class InvalidCredentialsError extends DomainError {
  readonly code = DOMAIN_ERROR_CODE.invalidCredentials;
  readonly details = {};

  constructor() {
    super('Invalid email or password');
  }
}

export class InvalidRefreshTokenError extends DomainError {
  readonly code = DOMAIN_ERROR_CODE.invalidRefreshToken;
  readonly details = {};

  constructor() {
    super('Refresh token is invalid');
  }
}

export class RefreshTokenReusedError extends DomainError {
  readonly code = DOMAIN_ERROR_CODE.refreshTokenReused;
  readonly details = {};

  constructor() {
    super('Refresh token was already used');
  }
}

export class InvalidCursorError extends DomainError {
  readonly code = DOMAIN_ERROR_CODE.invalidCursor;
  readonly details = {};

  constructor() {
    super('Pagination cursor is invalid');
  }
}
