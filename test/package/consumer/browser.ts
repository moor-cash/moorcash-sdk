import { createMoor } from '@moorcash/sdk';
import { browserProver, browserStorage } from '@moorcash/sdk/browser';

export const open = (keyRoot: Uint8Array, worker: () => Worker) =>
  createMoor().open({ keyRoot, prover: browserProver({ worker }), storage: browserStorage() });
