import { afterAll, afterEach, expect } from 'vitest';
import { takeOpenApiViolations } from '@orders/core/testing';

const MESSAGE = 'responses or requests the OpenAPI document does not describe';

// Vitest setup file: the guard records instead of throwing, so each test ends by asserting it recorded nothing.
afterEach(() => {
  expect(takeOpenApiViolations(), MESSAGE).toEqual([]);
});

// Requests a file makes after its last test (in afterAll) are checked here, before the record is dropped with the file.
afterAll(() => {
  expect(takeOpenApiViolations(), MESSAGE).toEqual([]);
});
