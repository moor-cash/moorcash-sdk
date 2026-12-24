import { expect, it } from 'vitest';

import { memoText } from '../../src/history';

const padded = (...bytes: number[]) => Uint8Array.from({ length: 64 }, (_, i) => bytes[i] ?? 0);

it('reads a memo back as text, and only as text', () => {
  expect(memoText(padded(...new TextEncoder().encode('Invoice 42')))).toBe('Invoice 42');
  expect(memoText(padded())).toBeUndefined();
  expect(memoText(padded(0xf1, 0x05, 0xff))).toBeUndefined();
});
