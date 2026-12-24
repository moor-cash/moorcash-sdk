// Installs the packed package in an empty project, as a developer would, and uses every entry point there.
import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = join(import.meta.dirname, '../..');
const folder = mkdtempSync(join(tmpdir(), 'moor-sdk-package-'));
const windows = process.platform === 'win32';
const run = (command, args, cwd = folder) =>
  execFileSync(command, args, { cwd, stdio: ['ignore', 'inherit', 'inherit'], shell: windows });

try {
  run('pnpm', ['exec', 'publint', '--strict'], root);
  run('pnpm', ['pack', '--pack-destination', folder], root);
  const tarball = readdirSync(folder).find((name) => name.endsWith('.tgz'));

  const { devDependencies, peerDependencies } = JSON.parse(
    readFileSync(join(root, 'package.json'), 'utf8'),
  );
  writeFileSync(
    join(folder, 'package.json'),
    JSON.stringify({
      name: 'consumer',
      private: true,
      type: 'module',
      dependencies: {
        '@moorcash/sdk': `file:./${tarball}`,
        viem: peerDependencies.viem,
        typescript: devDependencies.typescript,
        '@types/node': devDependencies['@types/node'],
      },
    }),
  );
  run('pnpm', ['install', '--ignore-workspace', '--prefer-offline', '--ignore-scripts']);
  cpSync(join(import.meta.dirname, 'consumer'), folder, { recursive: true });

  for (const [module, moduleResolution] of [
    ['nodenext', 'nodenext'],
    ['esnext', 'bundler'],
  ]) {
    // skipLibCheck off: the published types must hold up on their own.
    const options = ['--noEmit', '--strict', '--skipLibCheck', 'false', '--target', 'es2023'];
    const lib = ['--lib', 'es2023,dom', '--types', 'node'];
    run('pnpm', [
      ...['exec', 'tsc', ...options, ...lib],
      ...['--module', module, '--moduleResolution', moduleResolution, 'use.ts', 'browser.ts'],
    ]);
  }
  // Reading a balance must work without snarkjs, which only proving needs.
  for (const name of readdirSync(join(folder, 'node_modules/.pnpm'))) {
    if (!name.startsWith('snarkjs@')) continue;
    rmSync(join(folder, 'node_modules/.pnpm', name), { recursive: true, force: true });
  }
  run('node', ['use.ts']);
  process.stdout.write('The packed package installs, type-checks and runs.\n');
} finally {
  rmSync(folder, { recursive: true, force: true });
}
