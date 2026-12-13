// `pnpm openapi:update`: regenerates the committed openapi.json of this app from its operations.
import { writeOpenApiDocument } from '@orders/core/http';
import { OPENAPI_FILE, publicApiDocument } from './routes/operations/index.ts';

writeOpenApiDocument(OPENAPI_FILE, publicApiDocument());
process.stdout.write(`wrote ${OPENAPI_FILE.pathname}\n`);
