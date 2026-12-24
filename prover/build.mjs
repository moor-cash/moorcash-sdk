// Compiles the Rust core to WebAssembly and writes it to src/prover/wasm.ts, which git ignores: what ships is always built
// from the source next to it. Inside a module it needs no file of its own, so every bundler can handle it.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const here = import.meta.dirname;
const target = 'wasm32-unknown-unknown';
const cargoHome = process.env.CARGO_HOME ?? join(homedir(), '.cargo');

execFileSync('cargo', ['build', '--release', '--locked', '--target', target], {
  cwd: here,
  stdio: ['ignore', 'inherit', 'inherit'],
  env: {
    ...process.env,
    // Error messages name source files. Keep the home folder of whoever builds out of them.
    CARGO_ENCODED_RUSTFLAGS: [
      `--remap-path-prefix=${cargoHome}=cargo`,
      `--remap-path-prefix=${here}=prover`,
    ].join('\x1f'),
  },
});

const wasm = readFileSync(join(here, 'target', target, 'release/moor_sdk_prover.wasm'));
if (wasm.includes(homedir())) throw new Error('the build contains a path of this computer');
writeFileSync(
  join(here, '../src/prover/wasm.ts'),
  `// Made by prover/build.mjs. Do not edit.\nexport const WASM = '${wasm.toString('base64')}';\n`,
);
