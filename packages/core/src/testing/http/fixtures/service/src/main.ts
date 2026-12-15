// Fastify-free process built only from the public entry @orders/core/process; spawned via startServiceProcess({ entry }).
import { HTTP_SHUTDOWN_TIMEOUT_MS, processEnvShape } from '@orders/core/process';

console.log(`fixture main ${Object.keys(processEnvShape(HTTP_SHUTDOWN_TIMEOUT_MS)).toSorted().join(',')}`);
