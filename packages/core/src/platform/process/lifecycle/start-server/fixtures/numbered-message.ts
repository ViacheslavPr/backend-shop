// Shared by start-server/index.test.ts and the config-error-exit fixture it spawns.
export const MESSAGE_LINES_ENV = 'MESSAGE_LINES';

/** `config line 1` … `config line N`, one per line. */
export function numberedMessage(lines: number): string {
  return Array.from({ length: lines }, (_, index) => `config line ${index + 1}`).join('\n');
}
