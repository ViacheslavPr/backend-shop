/** Returns whatever the operation rejected with; fails if it resolved. */
export async function rejectionOf(operation: Promise<unknown>): Promise<unknown> {
  try {
    await operation;
  } catch (error: unknown) {
    return error;
  }
  throw new Error('Expected the operation to be rejected, but it succeeded');
}
