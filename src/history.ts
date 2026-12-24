import type { OwnedNote, Scanner } from '@moor/shielded';
import type { Address, Hex } from 'viem';

interface Entry {
  /** Stays the same across scans. */
  id: string;
  /** When its block was made; undefined when the RPC does not say. */
  time: Date | undefined;
  hash: Hex | undefined;
}

export type HistoryEntry = Entry &
  (
    | {
        kind: 'deposit' | 'withdrawal';
        token: Address;
        /** What reached the private balance, or left it with the fee included. */
        amount: bigint;
        fee: bigint;
        /** The public account on the other side. */
        account: Address;
      }
    | { kind: 'sent'; token: Address; amount: bigint; to: string; memo: string | undefined }
    | { kind: 'received'; token: Address; amount: bigint; memo: string | undefined }
    | { kind: 'swap'; from: Address; amount: bigint; to: Address; amountOut: bigint }
  );

/** The text of a memo; undefined when it is empty or holds something else than text. */
export function memoText(memo: Uint8Array): string | undefined {
  let end = memo.length;
  while (end > 0 && memo[end - 1] === 0) end--;
  if (end === 0) return undefined;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(memo.subarray(0, end));
  } catch {
    return undefined;
  }
}

/** Everything the private balance did, newest first. */
export function historyOf(scanner: Scanner, tokenOf: (assetId: bigint) => Address): HistoryEntry[] {
  const entry = (
    kind: HistoryEntry['kind'],
    at: { position: number; time?: bigint; transactionHash?: Hex },
  ) => ({
    position: at.position,
    id: `${kind}-${at.position}`,
    time: at.time === undefined ? undefined : new Date(Number(at.time) * 1_000),
    hash: at.transactionHash,
  });
  const received = (note: OwnedNote) => note.received === true;
  return [
    ...scanner.transfers().map((t) => ({
      ...entry(t.kind, t),
      kind: t.kind,
      token: t.token,
      amount: t.amount,
      fee: t.fee,
      account: t.account,
    })),
    ...scanner.sent().map((p) => ({
      ...entry('sent', p),
      kind: 'sent' as const,
      token: tokenOf(p.assetId),
      amount: p.value,
      to: p.recipient,
      memo: memoText(p.memo),
    })),
    ...scanner
      .notes({ includeSpent: true })
      .filter(received)
      .map((n) => ({
        ...entry('received', n),
        kind: 'received' as const,
        token: tokenOf(n.note.assetId),
        amount: n.note.value,
        memo: memoText(n.memo),
      })),
    ...scanner.swaps().map((s) => ({
      ...entry('swap', s),
      kind: 'swap' as const,
      from: s.tokenIn,
      amount: s.amountIn + s.swapFee,
      to: s.tokenOut,
      amountOut: s.amountOut,
    })),
  ]
    .sort((a, b) => b.position - a.position)
    .map(({ position: _position, ...rest }) => rest);
}
