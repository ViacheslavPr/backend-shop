/**
 * Follows `path` through nested objects of unknown type and returns what it finds: undefined as soon as a step is not
 * an object or lacks the key. For shapes no type describes, such as the `meta` of a Prisma error.
 */
export function readField(source: unknown, ...path: readonly string[]): unknown {
  return path.reduce<unknown>(
    (current, key) => (typeof current === 'object' && current !== null ? Reflect.get(current, key) : undefined),
    source,
  );
}
