import { parentPort } from 'node:worker_threads';

import { serve } from './prover/serve';

serve(
  (reply) => parentPort!.postMessage(reply),
  (onRequest) => parentPort!.on('message', onRequest),
);
