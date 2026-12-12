/**
 * ProblemDetails from @orders/contracts as it must appear in a response body: io 'output', so
 * `additionalProperties: false`, and no `$schema`.
 */
export const PROBLEM_DETAILS_JSON = {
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
