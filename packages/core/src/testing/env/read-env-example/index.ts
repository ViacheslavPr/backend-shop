import { readFile } from 'node:fs/promises';

const ENV_LINE = /^([A-Z_]+)=(.*)$/;

/** Reads `<packageDir>.env.example` (packageDir ends with `/`) into a key → value map; comments and blank lines are skipped. */
export async function readEnvExample(packageDir: string): Promise<Record<string, string>> {
  const text = await readFile(`${packageDir}.env.example`, 'utf8');
  const entries = text
    .split('\n')
    .map((line) => ENV_LINE.exec(line.trim()))
    .filter((match) => match !== null)
    .map((match): [string, string] => [match[1] ?? '', match[2] ?? '']);
  return Object.fromEntries(entries);
}
