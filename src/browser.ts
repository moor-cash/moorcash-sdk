import { workerProver } from '@moor/shielded';

import { CIRCUIT_URL, circuitAt } from './circuit';
import type { ScanStorage } from './private-balance';
import type { Prover } from './prover';

export interface BrowserProverOptions {
  /**
   * A module worker that runs `@moorcash/sdk/worker`:
   * `new Worker(new URL('./moor-worker.js', import.meta.url), { type: 'module' })`, where that file holds
   * `import '@moorcash/sdk/worker'`.
   */
  worker: Worker;
  /** Where the circuit files are served. Default: moor.cash, 85 MB, which the browser keeps in its cache. */
  url?: string;
}

/** Makes proofs in a worker of this page. Nothing about a payment leaves the browser for it. */
export function browserProver({ worker, url = CIRCUIT_URL }: BrowserProverOptions): Prover {
  const prover = workerProver({ worker, ...circuitAt(url) });
  return {
    prove: (input) => prover.prove(input),
    close: () => Promise.resolve(prover.terminate()),
  };
}

/** Keeps scans in the browser's IndexedDB, sealed with a key derived from the account's own. */
export const browserStorage = (): ScanStorage => ({ indexedDB: globalThis.indexedDB });
