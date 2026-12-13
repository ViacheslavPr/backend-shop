import { ProblemDetails } from '@orders/contracts';
import { COMPONENT_PREFIX } from '../../../platform/http/openapi/component-schemas/index.ts';

/**
 * The ProblemDetails component of @orders/contracts as a document holds it: io 'output', so
 * `additionalProperties: false`, no `$schema`, and the description and examples of its meta.
 */
export const PROBLEM_DETAILS_JSON = {
  description: ProblemDetails.meta()?.description,
  examples: ProblemDetails.meta()?.examples,
  type: 'object',
  properties: {
    type: { type: 'string' },
    title: { type: 'string' },
    status: { type: 'integer', minimum: 400, maximum: 599 },
    detail: { type: 'string' },
    instance: { type: 'string' },
    code: { type: 'string' },
    requestId: { type: 'string', minLength: 1 },
    details: { type: 'object', propertyNames: { type: 'string' }, additionalProperties: {} },
  },
  required: ['type', 'title', 'status', 'requestId'],
  additionalProperties: false,
} as const;

/** How every problem body points at the ProblemDetails component. */
export const PROBLEM_DETAILS_REF = { $ref: `${COMPONENT_PREFIX}ProblemDetails` } as const;
