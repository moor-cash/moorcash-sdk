import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { nodeProver } from '../../src/node';

// The real files are 85 MB; these stand in for them.
vi.mock('../../interface/apps/web/proving/files.json', async () => {
  const { createHash } = await import('node:crypto');
  const file = (name: string, text: string) => ({
    name,
    size: text.length,
    sha256: createHash('sha256').update(text).digest('hex'),
  });
  return {
    default: {
      partSize: 4,
      wasm: file('joinsplit.wasm', 'wasm'),
      zkey: file('joinsplit.zkey', 'zkey in three'),
    },
  };
});

let directory: string;
const served = (text: Record<'wasm' | 'zkey', string>) =>
  vi.fn((url: string) => {
    const [, name, part] = /-joinsplit\.(wasm|zkey)\.(\d+)$/.exec(url)!;
    const at = Number(part) * 4;
    return Promise.resolve(new Response(text[name as 'wasm' | 'zkey'].slice(at, at + 4)));
  });

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'moor-sdk-'));
});
afterEach(() => {
  vi.unstubAllGlobals();
  rmSync(directory, { recursive: true, force: true });
});

it('downloads the circuit once and joins its parts', async () => {
  const fetch = served({ wasm: 'wasm', zkey: 'zkey in three' });
  vi.stubGlobal('fetch', fetch);
  await nodeProver({ directory, url: 'https://files.example/' });
  expect(fetch.mock.calls.every(([url]) => url.startsWith('https://files.example/'))).toBe(true);
  expect(readdirSync(directory).sort()).toEqual(['joinsplit.wasm', 'joinsplit.zkey']);
  expect(readFileSync(join(directory, 'joinsplit.zkey'), 'utf8')).toBe('zkey in three');

  fetch.mockClear();
  await nodeProver({ directory });
  expect(fetch).not.toHaveBeenCalled();
});

it('replaces a saved file that was changed', async () => {
  vi.stubGlobal('fetch', served({ wasm: 'wasm', zkey: 'zkey in three' }));
  writeFileSync(join(directory, 'joinsplit.zkey'), 'zkey in THREE');
  await nodeProver({ directory });
  expect(readFileSync(join(directory, 'joinsplit.zkey'), 'utf8')).toBe('zkey in three');
});

it('refuses another file from the server, and saves nothing', async () => {
  vi.stubGlobal('fetch', served({ wasm: 'wasm', zkey: 'other key 123' }));
  await expect(nodeProver({ directory })).rejects.toMatchObject({ code: 'circuit-file' });
  expect(readdirSync(directory)).not.toContain('joinsplit.zkey');
});
