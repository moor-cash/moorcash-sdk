import { WASM } from './wasm';
import {
  COEFFICIENT_BYTES,
  G1_BYTES,
  G2_BYTES,
  SCALAR_BYTES,
  pointBytes,
  type Query,
} from './zkey';

/** What prover/src/lib.rs exports. Every argument is an address or a count. */
interface Exports {
  memory: WebAssembly.Memory;
  allocate: (size: number) => number;
  release: (at: number, size: number) => void;
  load_g1: (points: number, count: number) => number;
  load_g2: Exports['load_g1'];
  sum_g1: (points: number, scalars: number, out: number) => void;
  sum_g2: Exports['sum_g1'];
  quotient: (
    ...args: [
      coefficients: number,
      count: number,
      witness: number,
      signals: number,
      size: number,
      out: number,
    ]
  ) => void;
  finish: (
    ...args: [sums: number, workers: number, key: number, random: number, out: number]
  ) => void;
}

const PROOF_BYTES = 2 * G1_BYTES + G2_BYTES;

/** One instance of the Rust core, with the parts of the proving key it was given. */
export class Core {
  readonly #wasm: Exports;
  readonly #points = new Map<Query, number>();
  #coefficients = { at: 0, count: 0 };

  constructor() {
    const bytes = Uint8Array.from(atob(WASM), (c) => c.charCodeAt(0));
    const { exports } = new WebAssembly.Instance(new WebAssembly.Module(bytes), {});
    this.#wasm = exports as unknown as Exports;
  }

  loadPoints(query: Query, points: Uint8Array): void {
    const load = query === 'b2' ? this.#wasm.load_g2 : this.#wasm.load_g1;
    const loaded = this.#with([points], ([at]) => load(at!, points.length / pointBytes(query)));
    this.#points.set(query, loaded);
  }

  loadCoefficients(coefficients: Uint8Array): void {
    const count = coefficients.length / COEFFICIENT_BYTES;
    this.#coefficients = { at: this.#write(coefficients), count };
  }

  /** The loaded points of a query, each times its scalar, added up. */
  sum(query: Query, scalars: Uint8Array): Uint8Array {
    const sum = query === 'b2' ? this.#wasm.sum_g2 : this.#wasm.sum_g1;
    return this.#output(pointBytes(query), [scalars], (out, [by]) =>
      sum(this.#points.get(query)!, by!, out),
    );
  }

  /** The scalars of the H points. */
  quotient(witness: Uint8Array, domain: number): Uint8Array {
    const { at, count } = this.#coefficients;
    const signals = witness.length / SCALAR_BYTES;
    return this.#output(domain * SCALAR_BYTES, [witness], (out, [given]) =>
      this.#wasm.quotient(at, count, given!, signals, domain, out),
    );
  }

  /** The proof as plain integers, from the sums of all workers and fresh randomness that hides the witness. */
  finish(sums: Uint8Array, workers: number, key: Uint8Array): Uint8Array {
    const random = crypto.getRandomValues(new Uint8Array(128));
    return this.#output(PROOF_BYTES, [sums, key, random], (out, [added, points, blinding]) =>
      this.#wasm.finish(added!, workers, points!, blinding!, out),
    );
  }

  #write(bytes: Uint8Array): number {
    const at = this.#wasm.allocate(bytes.length);
    if (at === 0) throw new WebAssembly.RuntimeError('out of memory');
    new Uint8Array(this.#wasm.memory.buffer, at, bytes.length).set(bytes);
    return at;
  }

  #with<T>(inputs: Uint8Array[], use: (at: number[]) => T): T {
    const at = inputs.map((bytes) => this.#write(bytes));
    const result = use(at);
    // Zeroed first: some of them hold the witness or the randomness of a proof.
    inputs.forEach(({ length }, i) => {
      new Uint8Array(this.#wasm.memory.buffer, at[i], length).fill(0);
      this.#wasm.release(at[i]!, length);
    });
    return result;
  }

  #output(
    size: number,
    inputs: Uint8Array[],
    run: (out: number, at: number[]) => void,
  ): Uint8Array {
    return this.#with([new Uint8Array(size), ...inputs], ([out, ...at]) => {
      run(out!, at);
      return new Uint8Array(this.#wasm.memory.buffer, out, size).slice();
    });
  }
}
