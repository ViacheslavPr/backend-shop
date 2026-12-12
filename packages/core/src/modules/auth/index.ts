// Public API of the auth module; other modules import only this file.
export { registerUser, verifyCredentials } from './services/auth/index.ts';
export { userExists } from './services/user-exists/index.ts';
export { REFRESH_TOKEN_TTL_MS, issueRefreshToken, revokeRefreshToken, rotateRefreshToken } from './services/refresh-token/index.ts';
export type { User } from './entities/user/index.ts';
export type {
  IssueRefreshTokenInput,
  IssuedRefreshToken,
  RegisterUserInput,
  RevokeRefreshTokenInput,
  RotateRefreshTokenInput,
  RotatedRefreshToken,
  VerifyCredentialsInput,
} from './types.ts';
