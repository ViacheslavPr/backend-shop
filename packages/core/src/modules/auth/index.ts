// Public API of the auth module; other modules import only this file.
export { registerUser, verifyCredentials } from './services/auth.service.ts';
export { REFRESH_TOKEN_TTL_MS, issueRefreshToken, revokeRefreshToken, rotateRefreshToken } from './services/refresh-token.service.ts';
export type { User } from './entities/user.entity.ts';
export type {
  IssueRefreshTokenInput,
  IssuedRefreshToken,
  RegisterUserInput,
  RevokeRefreshTokenInput,
  RotateRefreshTokenInput,
  RotatedRefreshToken,
  VerifyCredentialsInput,
} from './types.ts';
