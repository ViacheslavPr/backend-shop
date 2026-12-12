import { createHash } from 'node:crypto';

/** Independent oracle for the stored token hash: hex SHA-256 computed here, not by the code under test. */
export function expectedSha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}
