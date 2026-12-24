import { Core } from './core';
import { computeWitness, type CircuitInput } from './witness';
import type { Query } from './zkey';

/** What a worker can be asked, and what it answers. */
export interface Tasks {
  /** Only the first worker gets the circuit and the coefficients: it plans the proof while the others add up points. */
  load(part: {
    queries: Partial<Record<Query, Uint8Array>>;
    circuit?: Uint8Array;
    coefficients?: Uint8Array;
  }): void;
  witness(input: CircuitInput): Uint8Array;
  quotient(job: { witness: Uint8Array; domain: number }): Uint8Array;
  sum(job: { query: Query; scalars: Uint8Array }): Uint8Array;
  finish(job: { sums: Uint8Array; workers: number; key: Uint8Array }): Uint8Array;
}

export interface Request {
  id: number;
  task: keyof Tasks;
  job: unknown;
}
/** `broken` after a crash inside WebAssembly, whose memory cannot be trusted from then on. */
export type Reply = { id: number } & ({ result: unknown } | { error: string; broken: boolean });

/** Runs in each worker. A worker does one task at a time, in the order they came. */
export function serve(
  reply: (reply: Reply) => void,
  listen: (onRequest: (request: Request) => void) => void,
): void {
  let circuit: WebAssembly.Module | undefined;
  let core: Core | undefined;
  const loaded = () => (core ??= new Core());

  const tasks: Tasks = {
    load(part) {
      for (const [query, points] of Object.entries(part.queries)) {
        loaded().loadPoints(query as Query, points);
      }
      if (part.coefficients) loaded().loadCoefficients(part.coefficients);
      if (part.circuit) circuit = new WebAssembly.Module(part.circuit as Uint8Array<ArrayBuffer>);
    },
    witness: (input) => computeWitness(circuit!, input),
    quotient: ({ witness, domain }) => loaded().quotient(witness, domain),
    sum: ({ query, scalars }) => loaded().sum(query, scalars),
    finish: ({ sums, workers, key }) => loaded().finish(sums, workers, key),
  };

  listen(({ id, task, job }) => {
    try {
      reply({ id, result: (tasks[task] as (job: unknown) => unknown)(job) });
    } catch (e) {
      reply({
        id,
        error: e instanceof Error ? e.message : String(e),
        broken: e instanceof WebAssembly.RuntimeError,
      });
    }
  });
}
