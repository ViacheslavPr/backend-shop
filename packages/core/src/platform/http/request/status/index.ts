export const OK = 200;
export const CREATED = 201;
export const NO_CONTENT = 204;
export const BAD_REQUEST = 400;
export const UNAUTHORIZED = 401;
export const NOT_FOUND = 404;
export const CONFLICT = 409;
export const UNPROCESSABLE_ENTITY = 422;
export const INTERNAL_SERVER_ERROR = 500;
export const SERVICE_UNAVAILABLE = 503;
/** The first status of the 4xx class: from it on a problem is the client's. */
export const CLIENT_ERROR_MIN_STATUS = 400;
/** The first status of the 5xx class: below it a problem is the client's, from it on the server's. */
export const SERVER_ERROR_MIN_STATUS = 500;
