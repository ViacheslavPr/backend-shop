// Carries no reason on purpose: clients must not learn why a credential was refused.
// The challenge, when given, becomes the www-authenticate header of the 401 response.
export class UnauthorizedError extends Error {
  readonly challenge: string | undefined;

  constructor(challenge?: string) {
    super('Unauthorized');
    this.name = 'UnauthorizedError';
    this.challenge = challenge;
  }
}
