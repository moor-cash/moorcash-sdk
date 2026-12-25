import files from '../interface/apps/web/proving/files.json';
import { provingFiles } from '../interface/apps/web/src/lib/provingFiles';
import { MoorError } from './errors';
import { concat } from './prover/zkey';

export interface CircuitFile {
  name: string;
  size: number;
  sha256: string;
}
export const CIRCUIT: CircuitFile = files.wasm;
export const PROVING_KEY: CircuitFile = files.zkey;

/** Moor's own copy. Another host can serve the same parts: the SHA-256 of both files is part of this package. */
export const CIRCUIT_URL = 'https://moor.cash/proving';

export async function isIntact(bytes: Uint8Array, { size, sha256 }: CircuitFile): Promise<boolean> {
  if (bytes.length !== size) return false;
  if (!globalThis.crypto?.subtle) {
    throw new MoorError(
      'circuit-file',
      'Checking the circuit files needs a page served over HTTPS.',
    );
  }
  const digest = await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>);
  return (
    Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('') === sha256
  );
}

/** Empty when `packed` is no gzip: what it was meant to be then fails its hash. */
const gunzip = (packed: ArrayBuffer) =>
  new Response(new Blob([packed]).stream().pipeThrough(new DecompressionStream('gzip')))
    .arrayBuffer()
    .then(
      (bytes) => new Uint8Array(bytes),
      () => new Uint8Array(),
    );

/** A circuit file from under `url`, where it is cut in parts of 20 MB and each is gzipped, as moor.cash serves it. */
export async function downloadCircuitFile(url: string, file: CircuitFile): Promise<Uint8Array> {
  const circuit = provingFiles(url.replace(/\/+$/, ''));
  const { gzipped } = file === CIRCUIT ? circuit.wasm : circuit.zkey;
  const download = async (init?: RequestInit) => {
    try {
      return concat(
        await Promise.all(
          gzipped.map(async (part) => {
            const response = await fetch(part, init);
            if (!response.ok) throw new Error(`${part} answered ${response.status}`);
            return gunzip(await response.arrayBuffer());
          }),
        ),
      );
    } catch (cause) {
      throw new MoorError('offline', `Could not download ${file.name}.`, { cause });
    }
  };
  const bytes = await download();
  if (await isIntact(bytes, file)) return bytes;
  // The browser may have kept a bad copy, so once more past its cache.
  const again = await download({ cache: 'reload' });
  if (await isIntact(again, file)) return again;
  throw new MoorError(
    'circuit-file',
    `${file.name} from ${url} is not the file this package uses.`,
  );
}
