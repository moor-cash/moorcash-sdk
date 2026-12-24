import type { Prover } from '../prover';
import type { Reply, Request, Tasks } from './serve';
import type { CircuitInput } from './witness';
import {
  G1_BYTES,
  QUERIES,
  SCALAR_BYTES,
  concat,
  pointBytes,
  readProvingKey,
  type ProvingKey,
  type Query,
} from './zkey';

/** A worker that runs serve(), in Node or in a browser. */
export interface WorkerHandle {
  post(request: Request, transfer: ArrayBuffer[]): void;
  /** `onFailure` hears of a worker that broke down, with everything it was asked still open. */
  listen(onReply: (reply: Reply) => void, onFailure: (error: Error) => void): void;
  terminate(): void | Promise<unknown>;
}

export interface CircuitFiles {
  circuit: Uint8Array;
  provingKey: Uint8Array;
}

export interface Groth16Options {
  /** Asked for with the first proof. */
  load: () => Promise<CircuitFiles>;
  startWorker: () => WorkerHandle;
  /** How many workers share the work. */
  workers: number;
}

/**
 * Groth16 over workers that hold a slice of the proving key each. Nearly all the time goes into adding up its points, and
 * such a sum can be cut anywhere. The workers keep their slices, so only the first proof waits for the files.
 */
export function groth16Prover({ load, startWorker, workers }: Groth16Options): Prover {
  let team: Promise<Team> | undefined;
  return {
    async prove(input) {
      const hired = (team ??= load().then((files) => Team.assemble(files, startWorker, workers)));
      try {
        return await (await hired).prove(input);
      } catch (e) {
        // A file that did not load, or a worker that crashed: the next proof starts over.
        if (
          await hired.then(
            (t) => t.isBroken(),
            () => true,
          )
        ) {
          if (team === hired) team = undefined;
          await hired.then(
            (t) => t.dismiss(),
            () => undefined,
          );
        }
        throw e;
      }
    },
    async close() {
      const hired = team;
      team = undefined;
      await hired?.then(
        (t) => t.dismiss(),
        () => undefined,
      );
    },
  };
}

type Shape = Pick<ProvingKey, 'signals' | 'publicSignals' | 'domain' | 'points'>;

class Team {
  private constructor(
    private readonly key: Shape,
    private readonly members: readonly Member[],
  ) {}

  static async assemble(
    { circuit, provingKey }: CircuitFiles,
    startWorker: () => WorkerHandle,
    count: number,
  ): Promise<Team> {
    const { coefficients, queries, ...shape } = readProvingKey(provingKey);
    const members = Array.from({ length: count }, () => new Member(startWorker()));
    const team = new Team(shape, members);
    try {
      await team.each((member, i) => {
        const slices = QUERIES.map((q) => [q, team.slice(queries[q], pointBytes(q), i)] as const);
        const planning = i === 0 ? { circuit, coefficients: coefficients.slice() } : {};
        return member.ask(
          'load',
          { queries: Object.fromEntries(slices), ...planning },
          slices.map(([, points]) => points.buffer),
        );
      });
      return team;
    } catch (e) {
      await team.dismiss();
      throw e;
    }
  }

  async prove(input: CircuitInput) {
    const { signals, publicSignals, domain, points } = this.key;
    const [planner] = this.members as [Member];
    const witness = await planner.ask('witness', input);
    if (witness.length !== signals * SCALAR_BYTES) {
      throw new Error('the witness does not fit the proving key');
    }
    // Asked for before the sums: the scalars of the H points come out of it.
    const quotient = planner.ask('quotient', { witness, domain });
    const scalars = {
      a: witness,
      b1: witness,
      b2: witness,
      c: witness.subarray((publicSignals + 1) * SCALAR_BYTES),
    };
    const [fromWitness, fromQuotient] = await Promise.all([
      this.each((member, i) =>
        Promise.all(
          (['a', 'b1', 'b2', 'c'] as const).map((query) =>
            this.sum(member, query, scalars[query], i),
          ),
        ),
      ),
      quotient.then((h) => this.each((member, i) => this.sum(member, 'h', h, i))),
    ]);
    const sums = concat(fromWitness.flatMap((sum, i) => [...sum, fromQuotient[i]!]));
    const proof = await planner.ask('finish', { sums, workers: this.members.length, key: points });

    const [ax, ay, bx0, bx1, by0, by1, cx, cy] = integers(proof, G1_BYTES / 2).map(String);
    return {
      proof: {
        pi_a: [ax!, ay!, '1'],
        pi_b: [
          [bx0!, bx1!],
          [by0!, by1!],
          ['1', '0'],
        ],
        pi_c: [cx!, cy!, '1'],
        protocol: 'groth16',
        curve: 'bls12381',
      },
      publicSignals: integers(
        witness.subarray(SCALAR_BYTES, (publicSignals + 1) * SCALAR_BYTES),
        SCALAR_BYTES,
      ),
    };
  }

  isBroken(): boolean {
    return this.members.some((member) => member.isBroken());
  }

  async dismiss(): Promise<void> {
    await this.each((member) => member.dismiss());
  }

  private each<T>(run: (member: Member, index: number) => Promise<T>): Promise<T[]> {
    return Promise.all(this.members.map(run));
  }

  private sum(member: Member, query: Query, scalars: Uint8Array, index: number) {
    const slice = this.slice(scalars, SCALAR_BYTES, index);
    return member.ask('sum', { query, scalars: slice }, [slice.buffer]);
  }

  /** The part of a list that worker `index` takes, as a copy that can be handed over. */
  private slice(list: Uint8Array, itemBytes: number, index: number): Uint8Array<ArrayBuffer> {
    const count = list.length / itemBytes;
    const from = (i: number) => Math.floor((count * i) / this.members.length) * itemBytes;
    return new Uint8Array(list.subarray(from(index), from(index + 1)));
  }
}

class Member {
  private readonly open = new Map<
    number,
    { resolve: (result: never) => void; reject: (error: Error) => void }
  >();
  private failure: Error | undefined;
  private asked = 0;

  constructor(private readonly worker: WorkerHandle) {
    worker.listen(
      (reply) => {
        if ('error' in reply && reply.broken) return this.fail(new Error(reply.error));
        const answer = this.open.get(reply.id);
        this.open.delete(reply.id);
        if ('error' in reply) answer?.reject(new Error(reply.error));
        else answer?.resolve(reply.result as never);
      },
      (error) => this.fail(error),
    );
  }

  ask<T extends keyof Tasks>(
    task: T,
    job: Parameters<Tasks[T]>[0],
    transfer: ArrayBuffer[] = [],
  ): Promise<ReturnType<Tasks[T]>> {
    if (this.failure) return Promise.reject(this.failure);
    const id = this.asked++;
    return new Promise((resolve, reject) => {
      this.open.set(id, { resolve, reject });
      this.worker.post({ id, task, job }, transfer);
    });
  }

  isBroken(): boolean {
    return this.failure !== undefined;
  }

  async dismiss(): Promise<void> {
    this.fail(new Error('the prover was closed'));
    await this.worker.terminate();
  }

  private fail(error: Error): void {
    this.failure ??= error;
    for (const { reject } of this.open.values()) reject(error);
    this.open.clear();
  }
}

/** Little-endian integers of `size` bytes each. */
function integers(bytes: Uint8Array, size: number): bigint[] {
  return Array.from({ length: bytes.length / size }, (_, i) => {
    const digits = Array.from(bytes.subarray(i * size, (i + 1) * size), (b) =>
      b.toString(16).padStart(2, '0'),
    );
    return BigInt(`0x${digits.reverse().join('')}`);
  });
}
