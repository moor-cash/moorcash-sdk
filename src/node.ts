import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Worker } from 'node:worker_threads';

import {
  CIRCUIT,
  CIRCUIT_URL,
  PROVING_KEY,
  downloadCircuitFile,
  isIntact,
  type CircuitFile,
} from './circuit';
import type { ScanStorage } from './private-balance';
import type { Prover } from './prover';
import { groth16Prover, type WorkerHandle } from './prover/groth16';
import type { Reply } from './prover/serve';
import { sqliteIndexedDB, type SqlValue } from './sqlite-idb';

export interface NodeProverOptions {
  /** A folder of yours for the two circuit files, 85 MB in all. They are downloaded into it once, 37 MB packed. */
  directory: string;
  /** Where to download them from, cut and gzipped under the names moor.cash uses. Default: moor.cash. */
  url?: string;
  /** How many threads make a proof. Default: one per core, at most 8. */
  threads?: number;
}

/** Makes proofs on threads of this process. Nothing about a payment leaves the machine for it. */
export async function nodeProver({
  directory,
  url = CIRCUIT_URL,
  threads = Math.min(availableParallelism(), 8),
}: NodeProverOptions): Promise<Prover> {
  await mkdir(directory, { recursive: true });
  const load = async () => {
    const [circuit, provingKey] = await Promise.all([
      circuitFile(directory, url, CIRCUIT),
      circuitFile(directory, url, PROVING_KEY),
    ]);
    return { circuit, provingKey };
  };
  // Now, so that a payment does not wait for the download. The bytes are read again with the first proof.
  await load();
  return groth16Prover({ load, startWorker: startThread, workers: threads });
}

function startThread(): WorkerHandle {
  const thread = new Worker(new URL('./node-worker.js', import.meta.url));
  return {
    post: (request, transfer) => thread.postMessage(request, transfer),
    listen(onReply, onFailure) {
      thread.on('message', (reply: Reply) => onReply(reply));
      thread.on('error', (e) => onFailure(e instanceof Error ? e : new Error(String(e))));
      thread.on('exit', () => onFailure(new Error('a proving thread stopped')));
    },
    terminate: () => thread.terminate(),
  };
}

/** Keeps scans in one SQLite file. What is in it is sealed, and useless without the account's keys. */
export function fileStorage(path: string): ScanStorage & { close(): void } {
  const db = new DatabaseSync(path);
  /** node:sqlite answers at once; the store wants promises, and a rejection rather than a throw. */
  const later = <T>(run: () => T) => new Promise<T>((resolve) => resolve(run()));
  const indexedDB = sqliteIndexedDB({
    execAsync: (sql) => later(() => db.exec(sql)),
    runAsync: (sql, params) => later(() => db.prepare(sql).run(...params)),
    getAllAsync: <T>(sql: string, params: SqlValue[]) =>
      later(() => db.prepare(sql).all(...params) as T[]),
  });
  return { indexedDB, close: () => db.close() };
}

async function circuitFile(directory: string, url: string, file: CircuitFile): Promise<Uint8Array> {
  const path = join(directory, file.name);
  const saved = await readFile(path).catch(() => null);
  if (saved && (await isIntact(saved, file))) return saved;
  const bytes = await downloadCircuitFile(url, file);
  // Renamed into place, so a second process never reads half a file.
  const partial = `${path}.${process.pid}.partial`;
  try {
    await writeFile(partial, bytes);
    await rename(partial, path);
  } catch (e) {
    await rm(partial, { force: true });
    throw e;
  }
  return bytes;
}
