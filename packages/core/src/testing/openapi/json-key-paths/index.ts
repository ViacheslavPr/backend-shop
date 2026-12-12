function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** JSON-pointer paths of every object property named `key`, at any depth, in document order. */
export function jsonKeyPaths(value: unknown, key: string, at = ''): readonly string[] {
  if (Array.isArray(value)) {
    return value.flatMap((item: unknown, index) => jsonKeyPaths(item, key, `${at}/${String(index)}`));
  }
  if (!isRecord(value)) {
    return [];
  }
  return Object.entries(value).flatMap(([name, child]) => {
    const here = `${at}/${name.replaceAll('~', '~0').replaceAll('/', '~1')}`;
    return [...(name === key ? [here] : []), ...jsonKeyPaths(child, key, here)];
  });
}
