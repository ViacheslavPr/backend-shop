import type { FastifyBaseLogger } from 'fastify';
import type { ProcessConfig } from '../process/types.ts';

export interface HttpAppOptions {
  readonly logger: FastifyBaseLogger;
}

export interface BaseConfig extends ProcessConfig {
  readonly port: number;
  readonly host: string;
}

/** What the client is told about a failure, before request-specific fields are added. */
export interface ProblemSpec {
  readonly status: number;
  readonly code: string;
  readonly detail?: string;
  readonly details?: Readonly<Record<string, unknown>>;
  readonly headers?: Readonly<Record<string, string>>;
}

export type Classifier = (error: unknown) => ProblemSpec | undefined;

export type FastifyStatusError = Error & { readonly code: string; readonly statusCode: number };

/** A problem already serialized, so sending it cannot fail on serialization. */
export interface SerializedProblem {
  readonly status: number;
  readonly body: string;
  readonly headers?: Readonly<Record<string, string>>;
}

export interface RequestValidationIssue {
  readonly path: readonly PropertyKey[];
  readonly message: string;
}
