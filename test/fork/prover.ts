import { fileURLToPath } from 'node:url';

import { nodeProver } from '@moorcash/sdk/node';

export const CIRCUIT_DIRECTORY = fileURLToPath(new URL('../../.cache/circuit', import.meta.url));

/** The real circuit files, downloaded on the first run. */
export const realProver = () => nodeProver({ directory: CIRCUIT_DIRECTORY });
