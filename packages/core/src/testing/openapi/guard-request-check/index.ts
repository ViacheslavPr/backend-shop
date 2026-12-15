import type { OpenApiParameter } from '../../../platform/http/types.ts';
import { isJsonObject } from '../../../platform/http/openapi/json-object/index.ts';
import type { GuardedExchange, GuardedOperation, IndexedParameter } from '../../types.ts';

function recordOf(value: unknown): Readonly<Record<string, unknown>> {
  return isJsonObject(value) ? value : {};
}

// Header names arrive lower-cased; the document may spell them in any case.
function parameterValue(exchange: GuardedExchange, parameter: OpenApiParameter): unknown {
  const { request } = exchange;
  const sources = { path: request.params, query: request.query, header: request.headers } as const;
  const name = parameter.in === 'header' ? parameter.name.toLowerCase() : parameter.name;
  return recordOf(sources[parameter.in])[name];
}

async function parameterViolations(
  exchange: GuardedExchange,
  target: GuardedOperation,
  { parameter, index }: IndexedParameter,
): Promise<readonly string[]> {
  const value = parameterValue(exchange, parameter);
  const where = `${parameter.in} parameter ${parameter.name}`;
  if (value === undefined) {
    return parameter.required ? [`${exchange.label}: accepted without required ${where}`] : [];
  }
  const isValid = await exchange.validator.isValid([...target.pointer, 'parameters', String(index), 'schema'], value);
  return isValid ? [] : [`${exchange.label}: accepted ${where} that the document refuses`];
}

async function bodyViolations(exchange: GuardedExchange, target: GuardedOperation): Promise<readonly string[]> {
  const { body } = exchange.request;
  const mediaType = Object.keys(target.operation.requestBody?.content ?? {})[0];
  if (mediaType === undefined) {
    return body === undefined ? [] : [`${exchange.label}: accepted a body the document does not describe`];
  }
  if (body === undefined) {
    return target.operation.requestBody?.required === true
      ? [`${exchange.label}: accepted without the required body`]
      : [];
  }
  const isValid = await exchange.validator.isValid(
    [...target.pointer, 'requestBody', 'content', mediaType, 'schema'],
    body,
  );
  return isValid ? [] : [`${exchange.label}: accepted a body that does not match the document`];
}

// Headers are left out: clients and proxies send many the API never reads.
function undocumentedQueryViolations(
  exchange: GuardedExchange,
  parameters: readonly OpenApiParameter[],
): readonly string[] {
  const documented = new Set(
    parameters.filter((parameter) => parameter.in === 'query').map((parameter) => parameter.name),
  );
  return Object.keys(recordOf(exchange.request.query))
    .filter((name) => !documented.has(name))
    .map((name) => `${exchange.label}: accepted undocumented query parameter ${name}`);
}

/** For a 2xx answer: the request passed the documented parameters and body, or the route takes undocumented input. */
export async function requestViolations(
  exchange: GuardedExchange,
  target: GuardedOperation,
): Promise<readonly string[]> {
  const parameters = target.operation.parameters ?? [];
  const checks = await Promise.all(
    parameters.map(async (parameter, index) => parameterViolations(exchange, target, { parameter, index })),
  );
  return [
    ...checks.flat(),
    ...undocumentedQueryViolations(exchange, parameters),
    ...(await bodyViolations(exchange, target)),
  ];
}
