import { serve, type Request } from './prover/serve';

serve(
  (reply) => globalThis.postMessage(reply),
  (onRequest) =>
    globalThis.addEventListener('message', (e: MessageEvent<Request>) => onRequest(e.data)),
);
