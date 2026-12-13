import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { packageVersion } from '../../../../http.ts';

let directory = '';

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'package-version-'));
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

async function manifest(content: string): Promise<URL> {
  const path = join(directory, 'package.json');
  await writeFile(path, content);
  return pathToFileURL(path);
}

describe('packageVersion', () => {
  it('reads the version of a package.json', async () => {
    expect(packageVersion(await manifest('{"name":"x","version":"1.4.2"}'))).toBe('1.4.2');
  });

  it("reads core's own package.json", () => {
    expect(packageVersion(new URL('../../../../../package.json', import.meta.url))).toBe('0.0.0');
  });

  it.each([
    ['no version', '{"name":"x"}'],
    ['an empty version', '{"version":""}'],
    ['a numeric version', '{"version":1}'],
  ])('refuses a manifest with %s', async (_case, content) => {
    const url = await manifest(content);

    expect(() => packageVersion(url)).toThrow(new Error(`${url.href} has no version string`));
  });
});
