import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { releaseProver, snarkjsProver } from '@moor/shielded';

import { CIRCUIT_FILES, CIRCUIT_URL, circuitAt } from './circuit';
import { MoorError } from './errors';
import type { ScanStorage } from './private-balance';
import type { Prover } from './prover';
import { sqliteIndexedDB, type SqlValue } from './sqlite-idb';

export interface NodeProverOptions {
  /** A folder of yours for the two circuit files, 85 MB in all. They are downloaded into it once. */
  directory: string;
  /** Where to download them from. Default: moor.cash. */
  url?: string;
}

/** Makes proofs in this process, on every core. Nothing about a payment leaves the machine for it. */
export async function nodeProver({
  directory,
  url = CIRCUIT_URL,
}: NodeProverOptions): Promise<Prover> {
  await mkdir(directory, { recursive: true });
  const [wasm, zkey] = await Promise.all(
    CIRCUIT_FILES.map((file) => circuitFile(directory, url, file)),
  );
  return { ...snarkjsProver({ wasm: wasm!, zkey: zkey! }), close: releaseProver };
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

type CircuitFile = (typeof CIRCUIT_FILES)[number];

const isIntact = (bytes: Uint8Array, { size, sha256 }: CircuitFile) =>
  bytes.length === size && createHash('sha256').update(bytes).digest('hex') === sha256;

async function circuitFile(directory: string, url: string, file: CircuitFile): Promise<Uint8Array> {
  const path = join(directory, file.name);
  const saved = await readFile(path).catch(() => null);
  if (saved && isIntact(saved, file)) return saved;
  const bytes = await download(url, file);
  if (!isIntact(bytes, file)) {
    throw new MoorError(
      'circuit-file',
      `${file.name} from ${url} is not the file this package uses.`,
    );
  }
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

async function download(url: string, file: CircuitFile): Promise<Uint8Array> {
  const circuit = circuitAt(url);
  const { parts } = file.name.endsWith('.wasm') ? circuit.wasm : circuit.zkey;
  try {
    const chunks = await Promise.all(
      parts.map(async (part) => {
        const response = await fetch(part);
        if (!response.ok) throw new Error(`${part} answered ${response.status}`);
        return new Uint8Array(await response.arrayBuffer());
      }),
    );
    return Buffer.concat(chunks);
  } catch (cause) {
    throw new MoorError('offline', `Could not download ${file.name}.`, { cause });
  }
}
