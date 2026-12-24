/** Makes the proofs a payment needs, on this machine: `nodeProver` or `browserProver`. */
export interface Prover {
  prove(input: Record<string, bigint | bigint[] | bigint[][]>): Promise<{
    proof: { pi_a: string[]; pi_b: string[][]; pi_c: string[]; protocol: string; curve: string };
    publicSignals: bigint[];
  }>;
  /** Stops its threads, so that the program can end. */
  close(): Promise<void>;
}
