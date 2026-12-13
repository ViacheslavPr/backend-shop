import { afterAll, afterEach } from 'vitest';
import { expectNoOpenApiViolations } from '@orders/core/testing';

// Vitest setup file: the guard records instead of throwing, so each test ends by asserting it recorded nothing.
afterEach(expectNoOpenApiViolations);

// Requests a file makes after its last test (in afterAll) are checked here, before the record is dropped with the file.
afterAll(expectNoOpenApiViolations);
