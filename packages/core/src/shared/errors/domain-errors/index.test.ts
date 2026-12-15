import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  ConcurrentModificationError,
  DomainError,
  EmailTakenError,
  IdempotencyConflictError,
  InvalidCredentialsError,
  InvalidCursorError,
  InvalidRefreshTokenError,
  InvalidStatusTransitionError,
  NotFoundError,
  RefreshTokenReusedError,
  UnknownProductsError,
} from '../../../index.ts';
import type { DomainErrorCode } from '../types.ts';

// Spec §6 "Errors": the stable codes apps map to HTTP. Copied verbatim from the spec.
const SPEC_CODES = [
  'NOT_FOUND',
  'UNKNOWN_PRODUCTS',
  'IDEMPOTENCY_CONFLICT',
  'INVALID_STATUS_TRANSITION',
  'CONCURRENT_MODIFICATION',
  'EMAIL_TAKEN',
  'INVALID_CREDENTIALS',
  'INVALID_REFRESH_TOKEN',
  'REFRESH_TOKEN_REUSED',
  'INVALID_CURSOR',
] as const;

const ONE_OF_EACH: readonly { readonly error: DomainError; readonly code: DomainErrorCode }[] = [
  { error: new NotFoundError('product'), code: 'NOT_FOUND' },
  { error: new UnknownProductsError([7, 9]), code: 'UNKNOWN_PRODUCTS' },
  { error: new IdempotencyConflictError(), code: 'IDEMPOTENCY_CONFLICT' },
  { error: new InvalidStatusTransitionError('CREATED', 'SHIPPED'), code: 'INVALID_STATUS_TRANSITION' },
  { error: new ConcurrentModificationError(), code: 'CONCURRENT_MODIFICATION' },
  { error: new EmailTakenError(), code: 'EMAIL_TAKEN' },
  { error: new InvalidCredentialsError(), code: 'INVALID_CREDENTIALS' },
  { error: new InvalidRefreshTokenError(), code: 'INVALID_REFRESH_TOKEN' },
  { error: new RefreshTokenReusedError(), code: 'REFRESH_TOKEN_REUSED' },
  { error: new InvalidCursorError(), code: 'INVALID_CURSOR' },
];

describe('DomainError hierarchy', () => {
  it.each(ONE_OF_EACH)('$code: is an Error and a DomainError carrying its exact code', ({ error, code }) => {
    // Assert
    expect(error).toBeInstanceOf(Error);
    expect(error).toBeInstanceOf(DomainError);
    expect(error.code).toBe(code);
  });

  it.each(ONE_OF_EACH)('$code: has a non-empty message', ({ error }) => {
    // Assert
    expect(error.message).not.toBe('');
  });

  it('the ten classes carry exactly the ten codes of the spec, each once', () => {
    // Act
    const codes = ONE_OF_EACH.map(({ error }) => error.code);

    // Assert
    expect([...codes].toSorted()).toEqual([...SPEC_CODES].toSorted());
  });

  it('DomainErrorCode is exactly the union of the spec codes', () => {
    expectTypeOf<DomainErrorCode>().toEqualTypeOf<(typeof SPEC_CODES)[number]>();
  });
});

describe('error details', () => {
  it.each(['user', 'product', 'order'] as const)('NotFoundError(%s) exposes the entity', (entity) => {
    // Act
    const error = new NotFoundError(entity);

    // Assert
    expect(error).toMatchObject({ code: 'NOT_FOUND', entity });
  });

  it('UnknownProductsError exposes the unknown product ids', () => {
    // Act
    const error = new UnknownProductsError([7, 9]);

    // Assert
    expect(error).toMatchObject({ code: 'UNKNOWN_PRODUCTS', productIds: [7, 9] });
  });

  it('UnknownProductsError copies productIds so mutating the source array does not change details', () => {
    // Arrange
    const source = [7, 9];
    const error = new UnknownProductsError(source);

    // Act
    source.push(11);
    source[0] = 99;

    // Assert
    expect(error.details).toEqual({ productIds: [7, 9] });
    expect(error.productIds).toEqual([7, 9]);
  });

  it('UnknownProductsError freezes details.productIds', () => {
    // Act
    const error = new UnknownProductsError([7, 9]);

    // Assert
    expect(Object.isFrozen(error.details['productIds'])).toBe(true);
    expect(Object.isFrozen(error.productIds)).toBe(true);
  });

  it('InvalidStatusTransitionError exposes from and to', () => {
    // Act
    const error = new InvalidStatusTransitionError('CONFIRMED', 'CREATED');

    // Assert
    expect(error).toMatchObject({ code: 'INVALID_STATUS_TRANSITION', from: 'CONFIRMED', to: 'CREATED' });
  });

  it('an error of one class is not an instance of another', () => {
    // Act
    const error = new IdempotencyConflictError();

    // Assert
    expect(error).not.toBeInstanceOf(NotFoundError);
    expect(error).not.toBeInstanceOf(ConcurrentModificationError);
  });
});

describe('DomainError public contract per class', () => {
  const cases = [
    {
      error: new NotFoundError('order'),
      cls: NotFoundError,
      name: 'NotFoundError',
      code: 'NOT_FOUND',
      message: 'order not found',
      details: { entity: 'order' },
    },
    {
      error: new UnknownProductsError([7, 9]),
      cls: UnknownProductsError,
      name: 'UnknownProductsError',
      code: 'UNKNOWN_PRODUCTS',
      message: 'Unknown products: 7, 9',
      details: { productIds: [7, 9] },
    },
    {
      error: new IdempotencyConflictError(),
      cls: IdempotencyConflictError,
      name: 'IdempotencyConflictError',
      code: 'IDEMPOTENCY_CONFLICT',
      message: 'Idempotency key was already used with a different request',
      details: {},
    },
    {
      error: new InvalidStatusTransitionError('CREATED', 'SHIPPED'),
      cls: InvalidStatusTransitionError,
      name: 'InvalidStatusTransitionError',
      code: 'INVALID_STATUS_TRANSITION',
      message: 'Order status cannot change from CREATED to SHIPPED',
      details: { from: 'CREATED', to: 'SHIPPED' },
    },
    {
      error: new ConcurrentModificationError(),
      cls: ConcurrentModificationError,
      name: 'ConcurrentModificationError',
      code: 'CONCURRENT_MODIFICATION',
      message: 'The resource was modified concurrently',
      details: {},
    },
    {
      error: new EmailTakenError(),
      cls: EmailTakenError,
      name: 'EmailTakenError',
      code: 'EMAIL_TAKEN',
      message: 'Email is already taken',
      details: {},
    },
    {
      error: new InvalidCredentialsError(),
      cls: InvalidCredentialsError,
      name: 'InvalidCredentialsError',
      code: 'INVALID_CREDENTIALS',
      message: 'Invalid email or password',
      details: {},
    },
    {
      error: new InvalidRefreshTokenError(),
      cls: InvalidRefreshTokenError,
      name: 'InvalidRefreshTokenError',
      code: 'INVALID_REFRESH_TOKEN',
      message: 'Refresh token is invalid',
      details: {},
    },
    {
      error: new RefreshTokenReusedError(),
      cls: RefreshTokenReusedError,
      name: 'RefreshTokenReusedError',
      code: 'REFRESH_TOKEN_REUSED',
      message: 'Refresh token was already used',
      details: {},
    },
    {
      error: new InvalidCursorError(),
      cls: InvalidCursorError,
      name: 'InvalidCursorError',
      code: 'INVALID_CURSOR',
      message: 'Pagination cursor is invalid',
      details: {},
    },
  ] as const;

  it.each(cases)(
    '$name: exact code, message, name, details and instanceof',
    ({ error, cls, name, code, message, details }) => {
      // Assert
      expect(error).toBeInstanceOf(cls);
      expect(error).toBeInstanceOf(DomainError);
      expect(error.code).toBe(code);
      expect(error.message).toBe(message);
      expect(error.name).toBe(name);
      expect(error.details).toStrictEqual(details);
    },
  );

  it('UnknownProductsError details carry a single id and an empty list faithfully', () => {
    // Act
    const one = new UnknownProductsError([5]);
    const none = new UnknownProductsError([]);

    // Assert
    expect(one.details).toStrictEqual({ productIds: [5] });
    expect(none.details).toStrictEqual({ productIds: [] });
  });

  it.each(['user', 'product', 'order'] as const)('NotFoundError(%s) details name that entity', (entity) => {
    // Act
    const error = new NotFoundError(entity);

    // Assert
    expect(error.details).toStrictEqual({ entity });
    expect(error.message).toBe(`${entity} not found`);
  });
});
