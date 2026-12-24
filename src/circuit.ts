import type { SplitFile } from '@moor/shielded';

import files from '../interface/apps/web/proving/files.json';
import { provingFiles } from '../interface/apps/web/src/lib/provingFiles';

export const CIRCUIT_FILES = [files.wasm, files.zkey] as const;

/** Moor's own copy. Any other host works too: the SHA-256 of both files is part of this package. */
export const CIRCUIT_URL = 'https://moor.cash/proving';

/** The circuit and the ceremony's proving key under `base`, cut in parts of 20 MB as moor.cash serves them. */
export const circuitAt = (base: string): { wasm: SplitFile; zkey: SplitFile } =>
  provingFiles(base.replace(/\/+$/, ''));
