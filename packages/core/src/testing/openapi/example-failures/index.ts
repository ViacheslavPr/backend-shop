import type { ExampleCheck } from '../../types.ts';
import { createDocumentValidator } from '../document-validator/index.ts';

const EXAMPLES_KEY = 'examples';
// Objects whose `examples` map (name -> Example Object) describes the value of their `schema`.
const EXAMPLE_MAP_OWNERS: ReadonlySet<string> = new Set(['content', 'parameters', 'headers']);
// Maps of schemas by name: a key named `examples` under them is a schema, not the keyword.
const SCHEMA_MAPS: ReadonlySet<string> = new Set(['properties', 'patternProperties', '$defs', 'schemas']);

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function locationOf(pointer: readonly string[]): string {
  return `/${pointer.join('/')}`;
}

// JSON Schema `examples` is an array of values of the schema that holds it.
function schemaExamples(schemaPointer: readonly string[], examples: readonly unknown[]): readonly ExampleCheck[] {
  return examples.map((value, index) => ({ location: locationOf([...schemaPointer, EXAMPLES_KEY, String(index)]), schemaPointer, hasValue: true, value }));
}

// An `examples` map of a media type, parameter or header: each Example Object's `value` is a value of the owner's schema.
function mapExamples(ownerPointer: readonly string[], examples: Readonly<Record<string, unknown>>): readonly ExampleCheck[] {
  return Object.entries(examples).map(([name, example]) => ({
    location: locationOf([...ownerPointer, EXAMPLES_KEY, name]),
    schemaPointer: [...ownerPointer, 'schema'],
    hasValue: isRecord(example) && 'value' in example,
    value: isRecord(example) ? example.value : undefined,
  }));
}

function examplesAt(pointer: readonly string[], examples: unknown): readonly ExampleCheck[] {
  if (Array.isArray(examples)) {
    return schemaExamples(pointer, examples);
  }
  return isRecord(examples) && EXAMPLE_MAP_OWNERS.has(pointer.at(-2) ?? '') ? mapExamples(pointer, examples) : [];
}

function isExamplesKeyword(pointer: readonly string[], key: string): boolean {
  return key === EXAMPLES_KEY && !SCHEMA_MAPS.has(pointer.at(-1) ?? '');
}

function collectExamples(node: unknown, pointer: readonly string[]): readonly ExampleCheck[] {
  if (Array.isArray(node)) {
    return node.flatMap((child: unknown, index) => collectExamples(child, [...pointer, String(index)]));
  }
  if (!isRecord(node)) {
    return [];
  }
  return Object.entries(node).flatMap(([key, child]) =>
    isExamplesKeyword(pointer, key) ? examplesAt(pointer, child) : collectExamples(child, [...pointer, key]),
  );
}

/**
 * Every example in the document (schema `examples`, and the `examples` maps of media types, parameters and headers)
 * checked against the JSON schema it describes, as the document states it; returns the location of each example that
 * fails or has no inline value, `[]` when all pass.
 */
export async function openApiExampleFailures(document: unknown): Promise<readonly string[]> {
  const validator = createDocumentValidator(document);
  try {
    const checks = collectExamples(document, []);
    const failures = await Promise.all(
      checks.map(async (check) => (check.hasValue && (await validator.isValid(check.schemaPointer, check.value)) ? [] : [check.location])),
    );
    return failures.flat();
  } finally {
    validator.close();
  }
}
