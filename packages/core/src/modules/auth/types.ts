export interface RegisterUserInput {
  /** Already normalized by the RegisterRequest contract; uniqueness is enforced on this value. */
  readonly email: string;
  readonly name: string;
  readonly password: string;
}

/** A new account with its first session: the raw refresh token exists only here. */
export interface RegisteredUserSession {
  readonly userId: number;
  readonly refreshToken: string;
  readonly expiresAt: Date;
}

export interface VerifyCredentialsInput {
  readonly email: string;
  readonly password: string;
}

export interface IssueRefreshTokenInput {
  readonly userId: number;
  readonly now: Date;
}

export interface IssuedRefreshToken {
  readonly refreshToken: string;
  readonly expiresAt: Date;
}

export interface RotateRefreshTokenInput {
  readonly refreshToken: string;
  readonly now: Date;
}

export interface RotatedRefreshToken {
  readonly userId: number;
  readonly refreshToken: string;
  readonly expiresAt: Date;
}

export interface RevokeRefreshTokenInput {
  readonly refreshToken: string;
  readonly now: Date;
}

export interface StoredRefreshToken {
  readonly id: string;
  readonly userId: number;
  readonly familyId: string;
  readonly expiresAt: Date;
  readonly revokedAt: Date | null;
  readonly replacedById: string | null;
}

export interface NewRefreshToken {
  readonly userId: number;
  readonly familyId: string;
  readonly expiresAt: Date;
}

export interface FamilyRevocation {
  readonly familyId: string;
  readonly now: Date;
}

/** A users row to insert: the password is already hashed. */
export interface NewUser {
  readonly email: string;
  readonly name: string;
  readonly passwordHash: string;
}

/** What login needs of a user: its id and stored password hash. */
export interface UserCredentials {
  readonly id: number;
  readonly passwordHash: string;
}
