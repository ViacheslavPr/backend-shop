// Fastify-free process built only from the public entry @orders/core/process; spawned via startServiceProcess({ entry }).
import { processEnvShape } from '@orders/core/process';

console.log(`fixture main ${Object.keys(processEnvShape(10_000)).sort().join(',')}`);
