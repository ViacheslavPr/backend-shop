/** A registered user as scenarios return it; the password hash never leaves business-logic. */
export interface User {
  readonly id: number;
  readonly email: string;
  readonly name: string;
  readonly createdAt: Date;
}
