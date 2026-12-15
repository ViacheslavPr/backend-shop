import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import type { ComponentSchemas, JsonSchema, SchemaIo } from '../../types.ts';
import { isJsonObject } from '../json-object/index.ts';

const JSON_SCHEMA_TARGET = 'draft-2020-12';
const LOCAL_REF_PREFIX = '#';
const LOCAL_DEF_PREFIX = '#/$defs/';
export const COMPONENT_PREFIX = '#/components/schemas/';
const DATE_TIME_FORMAT = 'date-time';
// Zod names a recursive schema without an id `__schema0`, `__schema1`, … per conversion, so these clash across operations.
const GENERATED_DEF_ID = /^__schema\d+$/;
const RECURSION_WITHOUT_ID = 'Recursive schema needs .meta({ id })';
// Keys Zod adds to a standalone JSON Schema file; OpenAPI rejects them inside a document.
const STANDALONE_KEYS: ReadonlySet<string> = new Set(['$schema', '$id', '$defs']);

// Every IsoDateTime would otherwise repeat a regex of about 300 characters that `format` already states.
function dropDateTimePattern(context: { readonly jsonSchema: z.core.JSONSchema.BaseSchema }): void {
  if (context.jsonSchema.format === DATE_TIME_FORMAT) {
    delete context.jsonSchema.pattern;
  }
}

function toComponentRef(ref: string): string {
  if (ref.startsWith(LOCAL_DEF_PREFIX)) {
    return `${COMPONENT_PREFIX}${ref.slice(LOCAL_DEF_PREFIX.length)}`;
  }
  if (ref.startsWith(LOCAL_REF_PREFIX)) {
    throw new Error(RECURSION_WITHOUT_ID);
  }
  return ref;
}

function rewriteObjectRefs(json: JsonSchema): JsonSchema {
  return Object.fromEntries(
    Object.entries(json).map(([key, child]) => [
      key,
      key === '$ref' && typeof child === 'string' ? toComponentRef(child) : rewriteRefs(child),
    ]),
  );
}

function rewriteRefs(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(rewriteRefs);
  }
  return isJsonObject(value) ? rewriteObjectRefs(value) : value;
}

// Standalone keys are removed only at a schema root; deeper down a key named `$id` or `$defs` is a property name.
function toDocumentSchema(value: unknown): JsonSchema {
  if (!isJsonObject(value)) {
    throw new Error('Zod produced a JSON schema that is not an object');
  }
  return rewriteObjectRefs(Object.fromEntries(Object.entries(value).filter(([key]) => !STANDALONE_KEYS.has(key))));
}

function addComponent(components: Map<string, JsonSchema>, id: string, definition: unknown): void {
  if (GENERATED_DEF_ID.test(id)) {
    throw new Error(RECURSION_WITHOUT_ID);
  }
  const json = toDocumentSchema(definition);
  const known = components.get(id);
  if (known !== undefined && !isDeepStrictEqual(known, json)) {
    throw new Error(`OpenAPI schema id "${id}" maps to two different JSON schemas`);
  }
  components.set(id, json);
}

/**
 * Converts each schema on its own instead of the whole `z.globalRegistry`, so only schemas the operations use
 * become components; the `$defs` of every conversion are merged by id.
 */
export function createComponentSchemas(): ComponentSchemas {
  const components = new Map<string, JsonSchema>();
  return {
    toJson(schema: z.ZodType, io: SchemaIo): JsonSchema {
      const raw = z.toJSONSchema(schema, { io, target: JSON_SCHEMA_TARGET, override: dropDateTimePattern });
      for (const [id, definition] of Object.entries(raw.$defs ?? {})) {
        addComponent(components, id, definition);
      }
      return toDocumentSchema(raw);
    },
    all: () => Object.fromEntries(components),
  };
}
