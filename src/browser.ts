import { CIRCUIT, CIRCUIT_URL, PROVING_KEY, downloadCircuitFile } from './circuit';
import type { ScanStorage } from './private-balance';
import type { Prover } from './prover';
import { groth16Prover, type WorkerHandle } from './prover/groth16';
import type { Reply } from './prover/serve';

export interface BrowserProverOptions {
  /**
   * Starts a module worker that runs `@moorcash/sdk/worker`:
   * `() => new Worker(new URL('./moor-worker.js', import.meta.url), { type: 'module' })`, where that file holds
   * `import '@moorcash/sdk/worker'`. Called once for each thread, with the first proof.
   */
  worker: () => Worker;
  /**
   * Where the circuit files are served, cut and gzipped under the names moor.cash uses. Default: moor.cash, 37 MB, which the
   * browser keeps in its cache.
   */
  url?: string;
  /** How many workers make a proof. Default: one per core, at most 8. */
  threads?: number;
}

/** Makes proofs in workers of this page. Nothing about a payment leaves the browser for it. */
export function browserProver({
  worker,
  url = CIRCUIT_URL,
  threads = Math.min(navigator.hardwareConcurrency, 8),
}: BrowserProverOptions): Prover {
  return groth16Prover({
    load: async () => {
      const [circuit, provingKey] = await Promise.all([
        downloadCircuitFile(url, CIRCUIT),
        downloadCircuitFile(url, PROVING_KEY),
      ]);
      return { circuit, provingKey };
    },
    startWorker: () => handle(worker()),
    workers: threads,
  });
}

const handle = (worker: Worker): WorkerHandle => ({
  post: (request, transfer) => worker.postMessage(request, transfer),
  listen(onReply, onFailure) {
    worker.addEventListener('message', (e: MessageEvent<Reply>) => onReply(e.data));
    worker.addEventListener('error', (e) =>
      onFailure(new Error(`a proving worker stopped: ${e.message || 'it did not load'}`)),
    );
  },
  terminate: () => worker.terminate(),
});

/** Keeps scans in the browser's IndexedDB, sealed with a key derived from the account's own. */
export const browserStorage = (): ScanStorage => ({ indexedDB: globalThis.indexedDB });
