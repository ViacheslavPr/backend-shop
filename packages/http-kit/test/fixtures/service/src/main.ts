// Fastify-free process built only from the public entry @orders/http-kit/process; spawned via startServiceProcess({ entry }).
import { processEnvShape } from '@orders/http-kit/process';

console.log(`fixture main ${Object.keys(processEnvShape()).sort().join(',')}`);
