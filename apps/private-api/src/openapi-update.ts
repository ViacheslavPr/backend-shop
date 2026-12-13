// `pnpm openapi:update`: regenerates the committed openapi.json of this app from its operations.
import { fileURLToPath } from 'node:url';
import { writeOpenApiDocument } from '@orders/core/http';
import { OPENAPI_FILE, privateApiDocument } from './routes/operations/index.ts';

writeOpenApiDocument(OPENAPI_FILE, privateApiDocument());
process.stdout.write(`wrote ${fileURLToPath(OPENAPI_FILE)}\n`);
