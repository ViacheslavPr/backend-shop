import { readFileSync } from 'node:fs';

function versionOf(manifest: unknown): unknown {
  return typeof manifest === 'object' && manifest !== null && 'version' in manifest ? manifest.version : undefined;
}

/** The `version` of the package.json at `manifestUrl`: what an app's OpenAPI document reports as info.version. */
export function packageVersion(manifestUrl: URL): string {
  const version = versionOf(JSON.parse(readFileSync(manifestUrl, 'utf8')));
  if (typeof version !== 'string' || version === '') {
    throw new Error(`${manifestUrl.href} has no version string`);
  }
  return version;
}
