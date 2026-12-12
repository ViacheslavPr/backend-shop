const SERIAL_DIGITS = 12;

/** A valid, readable version-4 UUID for fixtures: `fixedUuid(1)` is 00000000-0000-4000-8000-000000000001. */
export function fixedUuid(serial: number): string {
  return `00000000-0000-4000-8000-${String(serial).padStart(SERIAL_DIGITS, '0')}`;
}
